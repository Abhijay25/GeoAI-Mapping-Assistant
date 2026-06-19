import { describe, it, expect } from "vitest";
import { buildOverpassQuery } from "@/lib/geo/overpass";

const CENTER = [103.85, 1.29] as const;

describe("buildOverpassQuery", () => {
  it("centers the around-filter on lat,lng (Overpass order)", () => {
    const q = buildOverpassQuery(CENTER, 5000, "restaurants");
    expect(q).toContain("around:5000,1.29,103.85");
    expect(q).toMatch(/amenity~"restaurant/);
    expect(q).toContain("out center tags;");
  });

  it("intersects amenity + cuisine for a cuisine-qualified term", () => {
    const q = buildOverpassQuery(CENTER, 5000, "italian restaurant");
    expect(q).toMatch(/\[amenity~"restaurant[^\]]*"\]\[cuisine~"italian",i\]/);
  });

  it("unions categories for 'a or b'", () => {
    const q = buildOverpassQuery(CENTER, 5000, "restaurant or bar");
    const nodeClauses = q.match(/node\(around[^)]*\)\[[^;]*\];/g) ?? [];
    expect(nodeClauses.length).toBeGreaterThanOrEqual(2); // separate clauses = union
    expect(q).toMatch(/amenity~"restaurant/);
    expect(q).toMatch(/amenity~"bar/);
  });

  it("intersects categories for 'a and b' (both on one element)", () => {
    const q = buildOverpassQuery(CENTER, 5000, "restaurant and bar");
    expect(q).toMatch(
      /node\(around[^)]*\)\[amenity~"restaurant[^\]]*"\]\[amenity~"bar[^\]]*"\]/,
    );
  });

  it("falls back to a name filter for an unknown category", () => {
    const q = buildOverpassQuery(CENTER, 5000, "wormholes");
    expect(q).toContain('["name"]');
  });
});
