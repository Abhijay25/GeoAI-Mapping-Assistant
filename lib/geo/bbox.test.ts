import { describe, it, expect } from "vitest";
import {
  bboxCenter,
  haversineKm,
  queryExceedsCoverage,
} from "@/lib/geo/bbox";
import type { Bbox } from "@/lib/types";

describe("haversineKm", () => {
  it("computes ~111km for one degree of latitude", () => {
    expect(haversineKm([0, 0], [0, 1])).toBeCloseTo(111.2, 0);
  });

  it("is zero for identical points", () => {
    expect(haversineKm([103.8, 1.3], [103.8, 1.3])).toBe(0);
  });
});

describe("bboxCenter", () => {
  it("returns the midpoint of a bbox", () => {
    expect(bboxCenter([0, 0, 10, 20])).toEqual([5, 10]);
  });
});

describe("queryExceedsCoverage", () => {
  // ~22km wide / 22km tall box around the equator origin.
  const bbox: Bbox = [-0.1, -0.1, 0.1, 0.1];

  it("returns null when the query circle fits inside coverage", () => {
    // center, small 1km radius well within the ~11km half-extent
    expect(queryExceedsCoverage([0, 0], 1, bbox)).toBeNull();
  });

  it("returns a caveat when the radius reaches beyond the data extent", () => {
    const caveat = queryExceedsCoverage([0, 0], 50, bbox);
    expect(caveat).not.toBeNull();
    expect(caveat).toMatch(/cover/i);
  });

  it("returns a caveat when the center is outside the dataset bbox", () => {
    expect(queryExceedsCoverage([5, 5], 1, bbox)).not.toBeNull();
  });

  it("returns null when there is no dataset bbox to compare against", () => {
    expect(queryExceedsCoverage([0, 0], 10, null)).toBeNull();
  });
});
