import { describe, it, expect } from "vitest";
import type { FeatureCollection, Geometry } from "geojson";
import {
  getAllFeatures,
  getDatasetSummary,
  loadFeatureCollection,
} from "@/lib/geo/duckdb";
import type { FeatureProperties } from "@/lib/types";

const sample: FeatureCollection<Geometry, FeatureProperties> = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { name: "Marina Bay" },
      geometry: { type: "Point", coordinates: [103.8607, 1.2834] },
    },
    {
      type: "Feature",
      properties: { name: "Sentosa route" },
      geometry: {
        type: "LineString",
        coordinates: [
          [103.82, 1.25],
          [103.83, 1.249],
        ],
      },
    },
    {
      type: "Feature",
      properties: { name: "Downtown district" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [103.84, 1.27],
            [103.86, 1.27],
            [103.86, 1.29],
            [103.84, 1.29],
            [103.84, 1.27],
          ],
        ],
      },
    },
  ],
};

describe("duckdb spatial layer", () => {
  it("loads a mixed-geometry FeatureCollection and reports a summary", async () => {
    const summary = await loadFeatureCollection(sample);
    expect(summary.featureCount).toBe(3);
    expect(summary.geometryTypes.sort()).toEqual([
      "LineString",
      "Point",
      "Polygon",
    ]);
    expect(summary.bbox).not.toBeNull();
    // bbox should span the input coordinates
    const [minLng, minLat, maxLng, maxLat] = summary.bbox!;
    expect(minLng).toBeCloseTo(103.82, 2);
    expect(minLat).toBeCloseTo(1.249, 2);
    expect(maxLng).toBeCloseTo(103.86, 2);
    expect(maxLat).toBeCloseTo(1.29, 2);
  });

  it("round-trips features back to GeoJSON with ids and properties", async () => {
    await loadFeatureCollection(sample);
    const fc = await getAllFeatures();
    expect(fc.features).toHaveLength(3);
    const point = fc.features.find((f) => f.geometry.type === "Point");
    expect(point?.properties?.name).toBe("Marina Bay");
    expect(typeof point?.id).toBe("number");
  });

  it("reports an empty dataset cleanly", async () => {
    await loadFeatureCollection({ type: "FeatureCollection", features: [] });
    const summary = await getDatasetSummary();
    expect(summary.featureCount).toBe(0);
    expect(summary.bbox).toBeNull();
  });
});
