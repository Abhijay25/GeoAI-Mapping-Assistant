import { describe, it, expect, beforeAll, vi } from "vitest";
import type { FeatureCollection, Geometry } from "geojson";
import { loadFeatureCollection } from "@/lib/geo/duckdb";
import {
  bufferFeatures,
  findFeatureIdsByName,
  findNearbyPlaces,
  nearestNeighbors,
  pointsInPolygon,
  withinDistance,
} from "@/lib/geo/operations";
import { fetchNearbyPlaces } from "@/lib/geo/overpass";
import type { FeatureProperties } from "@/lib/types";

// Overpass is an external API — mock it so tests stay offline and deterministic.
vi.mock("@/lib/geo/overpass", () => ({ fetchNearbyPlaces: vi.fn() }));
const mockFetch = vi.mocked(fetchNearbyPlaces);

// ids are assigned by load order (index):
// 0 A point, 1 B point (~1.1km E of A), 2 C point (~5.5km), 3 D point (~16km),
// 4 polygon containing A & B, 5 linestring far to the east.
const dataset: FeatureCollection<Geometry, FeatureProperties> = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", properties: { name: "A" }, geometry: { type: "Point", coordinates: [103.85, 1.29] } },
    { type: "Feature", properties: { name: "B" }, geometry: { type: "Point", coordinates: [103.86, 1.29] } },
    { type: "Feature", properties: { name: "C" }, geometry: { type: "Point", coordinates: [103.9, 1.29] } },
    { type: "Feature", properties: { name: "D" }, geometry: { type: "Point", coordinates: [104.0, 1.29] } },
    {
      type: "Feature",
      properties: { name: "District" },
      geometry: {
        type: "Polygon",
        coordinates: [[[103.84, 1.28], [103.87, 1.28], [103.87, 1.3], [103.84, 1.3], [103.84, 1.28]]],
      },
    },
    {
      type: "Feature",
      properties: { name: "Far route" },
      geometry: { type: "LineString", coordinates: [[104.5, 1.29], [104.6, 1.29]] },
    },
  ],
};

beforeAll(async () => {
  await loadFeatureCollection(dataset);
});

const ids = (fc: FeatureCollection) => fc.features.map((f) => f.id);

describe("withinDistance", () => {
  it("returns features within the radius and excludes those beyond", async () => {
    const res = await withinDistance({ kind: "point", lng: 103.85, lat: 1.29 }, 2);
    expect(ids(res.geojson)).toContain(1); // B ~1.1km
    expect(ids(res.geojson)).not.toContain(2); // C ~5.5km
    expect(ids(res.geojson)).not.toContain(3); // D ~16km
    expect(res.summary).toMatch(/within 2 km/);
  });

  it("flags a coverage caveat when the radius exceeds the data extent", async () => {
    const res = await withinDistance({ kind: "point", lng: 103.85, lat: 1.29 }, 50);
    expect(res.coverageCaveat).toBeDefined();
    expect(res.coverageCaveat).toMatch(/cover|extent/i);
  });

  it("returns an empty result cleanly for a far-away reference", async () => {
    const res = await withinDistance({ kind: "point", lng: 120, lat: 1.29 }, 1);
    expect(res.geojson.features).toHaveLength(0);
    expect(res.summary).toMatch(/no features/i);
  });
});

describe("bufferFeatures", () => {
  it("buffers a point into a polygon with the radius recorded", async () => {
    const res = await bufferFeatures({ kind: "point", lng: 103.85, lat: 1.29 }, 5);
    expect(res.geojson.features).toHaveLength(1);
    const buffer = res.geojson.features[0];
    expect(buffer.geometry.type).toBe("Polygon");
    expect(buffer.properties?.radiusKm).toBe(5);
    // a real buffer ring has many vertices
    const ring = (buffer.geometry as GeoJSON.Polygon).coordinates[0];
    expect(ring.length).toBeGreaterThan(10);
  });

  it("buffers selected features by id", async () => {
    const res = await bufferFeatures({ kind: "features", ids: [0, 1] }, 1);
    expect(res.geojson.features).toHaveLength(2);
    expect(res.geojson.features.every((f) => f.geometry.type === "Polygon")).toBe(true);
  });
});

describe("nearestNeighbors", () => {
  it("returns k nearest features to a referenced feature, excluding itself", async () => {
    const res = await nearestNeighbors({ kind: "features", ids: [0] }, 2);
    expect(res.geojson.features).toHaveLength(2);
    expect(ids(res.geojson)).not.toContain(0); // excludes the reference
  });

  it("caveats when fewer features exist than requested", async () => {
    const res = await nearestNeighbors({ kind: "point", lng: 103.85, lat: 1.29 }, 100);
    expect(res.coverageCaveat).toMatch(/fewer/i);
  });
});

describe("pointsInPolygon", () => {
  it("returns only points contained by the polygon", async () => {
    const res = await pointsInPolygon([4]);
    expect(ids(res.geojson).sort()).toEqual([0, 1]); // A and B are inside the district
  });
});

describe("findNearbyPlaces", () => {
  const ref = { kind: "point" as const, lng: 103.85, lat: 1.29 };

  it("ranks mocked OSM places by true distance and tags them as nearby", async () => {
    mockFetch.mockResolvedValue([
      { osmId: 3, name: "Far Cafe", tags: {}, lng: 103.9, lat: 1.29 }, // ~5.5km
      { osmId: 1, name: "Near Cafe", tags: {}, lng: 103.851, lat: 1.29 }, // ~0.1km
      { osmId: 2, name: "Mid Cafe", tags: {}, lng: 103.86, lat: 1.29 }, // ~1.1km
    ]);
    const res = await findNearbyPlaces(ref, "cafe", 2, 10);

    expect(res.geojson.features).toHaveLength(2); // closest k=2
    const names = res.geojson.features.map((f) => f.properties?.name);
    expect(names).toEqual(["Near Cafe", "Mid Cafe"]); // sorted nearest-first
    const first = res.geojson.features[0];
    expect(first.geometry.type).toBe("Point");
    expect(first.properties?.kind).toBe("nearby");
    expect(first.properties?.source).toBe("osm");
    expect(typeof first.properties?.distanceKm).toBe("number");
    expect(res.summary).toMatch(/nearest cafe/i);
  });

  it("returns a clean empty result when Overpass has no matches", async () => {
    mockFetch.mockResolvedValue([]);
    const res = await findNearbyPlaces(ref, "hospital", 5, 3);
    expect(res.geojson.features).toHaveLength(0);
    expect(res.summary).toMatch(/no hospital/i);
  });
});

describe("findFeatureIdsByName", () => {
  it("matches features by name case-insensitively", async () => {
    expect(await findFeatureIdsByName("district")).toEqual([4]);
  });
});
