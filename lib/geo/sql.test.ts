import { describe, it, expect } from "vitest";
import {
  nearbyPlacesSql,
  refGeomFromIdsExpr,
  refGeomFromPointExpr,
} from "@/lib/geo/sql";

describe("refGeomFromIdsExpr", () => {
  it("unions the geometries of the given ids", () => {
    const sql = refGeomFromIdsExpr([0, 2]);
    expect(sql).toContain("ST_Union_Agg(geom)");
    expect(sql).toContain("id IN (0, 2)");
  });

  it("drops non-integer ids (injection safety)", () => {
    const sql = refGeomFromIdsExpr([1, 2.5, Number.NaN]);
    expect(sql).toContain("id IN (1)");
  });
});

describe("refGeomFromPointExpr", () => {
  it("builds an ST_Point from finite coords", () => {
    expect(refGeomFromPointExpr(103.8, 1.3)).toBe("ST_Point(103.8, 1.3)");
  });

  it("rejects non-finite coords", () => {
    expect(() => refGeomFromPointExpr(Number.POSITIVE_INFINITY, 1.3)).toThrow();
  });
});

describe("nearbyPlacesSql", () => {
  const sql = nearbyPlacesSql({
    refGeomExpr: "ST_Point(103.8, 1.3)",
    centerLat: 1.3,
    poiTable: "overpass_pois",
    k: 5,
  });

  it("ranks by nearest-edge metric distance with cos-lat correction", () => {
    expect(sql).toContain("ST_Distance(");
    expect(sql).toContain("EPSG:3857");
    expect(sql).toContain("cos(radians(1.3))");
  });

  it("orders by distance and limits to k", () => {
    expect(sql).toContain("ORDER BY dist_km");
    expect(sql).toContain("LIMIT 5");
  });

  it("emits the reference CTE and GeoJSON output", () => {
    expect(sql).toContain("WITH ref AS");
    expect(sql).toContain("ST_AsGeoJSON(ST_Point(p.lng, p.lat))");
    expect(sql).toContain("FROM overpass_pois p, ref");
  });
});
