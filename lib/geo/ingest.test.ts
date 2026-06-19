import { describe, it, expect } from "vitest";
import { IngestError, MAX_BYTES, parseFeatureCollection } from "@/lib/geo/ingest";

const valid = JSON.stringify({
  type: "FeatureCollection",
  features: [
    { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [103.8, 1.3] } },
  ],
});

describe("parseFeatureCollection", () => {
  it("accepts a valid FeatureCollection", () => {
    const fc = parseFeatureCollection(valid);
    expect(fc.features).toHaveLength(1);
  });

  it("rejects invalid JSON", () => {
    expect(() => parseFeatureCollection("{not json")).toThrow(IngestError);
  });

  it("rejects non-FeatureCollection types", () => {
    expect(() => parseFeatureCollection(JSON.stringify({ type: "Feature" }))).toThrow(
      /FeatureCollection/,
    );
  });

  it("rejects empty feature arrays", () => {
    expect(() =>
      parseFeatureCollection(JSON.stringify({ type: "FeatureCollection", features: [] })),
    ).toThrow(/no features/i);
  });

  it("rejects unsupported geometry types", () => {
    const bad = JSON.stringify({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: { type: "Circle" } }],
    });
    expect(() => parseFeatureCollection(bad)).toThrow(/unsupported geometry/i);
  });

  it("rejects a declared non-4326 CRS", () => {
    const bad = JSON.stringify({
      type: "FeatureCollection",
      crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::3414" } },
      features: [
        { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [0, 0] } },
      ],
    });
    expect(() => parseFeatureCollection(bad)).toThrow(/EPSG:4326/);
  });

  it("rejects oversized payloads with status 413", () => {
    try {
      parseFeatureCollection(valid, MAX_BYTES + 1);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(IngestError);
      expect((e as IngestError).status).toBe(413);
    }
  });
});
