/**
 * Pure DuckDB Spatial SQL builders. No DB access here — these return SQL strings
 * so they can be unit-tested in isolation and reviewed in one place.
 *
 * Safety: every value interpolated here is a number or an integer id that the
 * caller has already validated (tool args are zod-checked). `num()` rejects
 * non-finite values and `idList()` drops anything that isn't an integer, so no
 * free-text ever reaches these strings. Name-based lookups use bound parameters
 * (see operations.ts), never interpolation.
 */

/** Columns that reconstruct a GeoJSON feature. Optionally prefix with a table alias. */
export function geojsonCols(alias = ""): string {
  const p = alias ? `${alias}.` : "";
  return `${p}id AS id, ${p}props::VARCHAR AS props, ST_AsGeoJSON(${p}geom) AS geom`;
}

/** Format a finite number for SQL interpolation. */
export function num(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Non-finite number in SQL: ${n}`);
  return String(n);
}

/** Comma-separated integer id list for `IN (...)`. Non-integers are dropped. */
export function idList(ids: readonly number[]): string {
  const ints = ids.filter((n) => Number.isInteger(n));
  return ints.length ? ints.join(", ") : "NULL";
}

/**
 * Predicate restricting rows to the given geometry `kind` literals, or `null` for
 * no constraint. `kinds` come from the geometry-filter allowlist (never user
 * free-text), so the literals are safe to single-quote inline. An empty `kinds`
 * array is an impossible filter → `FALSE` (matches nothing).
 */
export function kindPredicate(
  kinds: readonly string[] | undefined,
  alias = "",
): string | null {
  if (kinds === undefined) return null;
  const p = alias ? `${alias}.` : "";
  if (kinds.length === 0) return "FALSE";
  return `${p}kind IN (${kinds.map((k) => `'${k}'`).join(", ")})`;
}

/** Resolve a set of feature ids to a single center point (centroid of their union). */
export function resolveCenterFromIdsSql(ids: readonly number[]): string {
  return `SELECT ST_X(c) AS lng, ST_Y(c) AS lat
          FROM (
            SELECT ST_Centroid(ST_Union_Agg(geom)) AS c
            FROM features WHERE id IN (${idList(ids)})
          )`;
}

/**
 * Resolve feature ids to center + extent metadata, so an operation can dispatch
 * on whether the reference is an area (polygon) or effectively a point/line.
 * `area` is the EPSG:4326 area (degrees², 0 for points/lines); `cover_m` is the
 * ground distance from the centroid to the bbox corner (a radius that covers the
 * whole geometry — used to size an Overpass `around` fetch for area queries).
 */
export function resolveRefMetaFromIdsSql(ids: readonly number[]): string {
  return `WITH u AS (SELECT ST_Union_Agg(geom) AS g FROM features WHERE id IN (${idList(ids)})),
               b AS (
                 SELECT g,
                        ST_Centroid(g) AS c,
                        ST_Point(ST_XMax(g), ST_YMax(g)) AS corner,
                        ST_Area(g) AS area
                 FROM u
               )
          SELECT ST_X(c) AS lng, ST_Y(c) AS lat, area,
                 ST_Distance_Sphere(c, corner) AS cover_m
          FROM b`;
}

/** Features whose centroid is within `meters` of (lng, lat). */
export function withinDistanceSql(
  lng: number,
  lat: number,
  meters: number,
  excludeIds: readonly number[] = [],
  kinds?: readonly string[],
): string {
  const dist = `ST_Distance_Sphere(ST_Centroid(geom), ST_Point(${num(lng)}, ${num(lat)}))`;
  const preds = [`${dist} <= ${num(meters)}`];
  if (excludeIds.length) preds.push(`id NOT IN (${idList(excludeIds)})`);
  const kp = kindPredicate(kinds);
  if (kp) preds.push(kp);
  return `SELECT ${geojsonCols()}
          FROM features
          WHERE ${preds.join(" AND ")}
          ORDER BY ${dist}`;
}

/**
 * Buffer the geometries of the given ids by `meters`.
 * Projects to Web Mercator (EPSG:3857), buffers in meters, projects back. The
 * per-feature cos(latitude) correction keeps the radius close to true ground
 * distance at low/mid latitudes (the Singapore sample is near the equator).
 */
export function bufferByIdsSql(ids: readonly number[], meters: number): string {
  return `SELECT id AS source_id, ST_AsGeoJSON(${bufferExpr("geom", meters)}) AS geom
          FROM features WHERE id IN (${idList(ids)})`;
}

/** Buffer a single (lng, lat) point by `meters`. */
export function bufferPointSql(lng: number, lat: number, meters: number): string {
  const point = `ST_Point(${num(lng)}, ${num(lat)})`;
  return `SELECT ST_AsGeoJSON(${bufferExpr(point, meters)}) AS geom`;
}

function bufferExpr(geom: string, meters: number): string {
  return `ST_Transform(
            ST_Buffer(
              ST_Transform(${geom}, 'EPSG:4326', 'EPSG:3857', always_xy := true),
              ${num(meters)} / ${cosLat(`ST_Y(ST_Centroid(${geom}))`)}
            ),
            'EPSG:3857', 'EPSG:4326', always_xy := true
          )`;
}

/** SQL expression yielding the reference geometry: union of the given feature ids. */
export function refGeomFromIdsExpr(ids: readonly number[]): string {
  return `(SELECT ST_Union_Agg(geom) FROM features WHERE id IN (${idList(ids)}))`;
}

/** SQL expression yielding the reference geometry: a single (lng, lat) point. */
export function refGeomFromPointExpr(lng: number, lat: number): string {
  return `ST_Point(${num(lng)}, ${num(lat)})`;
}

/**
 * Rank the rows of a loaded POI table by true (nearest-edge) distance to a
 * reference geometry, returning the closest `k` as GeoJSON points.
 *
 * Distance is measured edge-to-edge in Web Mercator (EPSG:3857) with a
 * cos(latitude) correction back to ground meters — the same approximation the
 * buffer math uses. Accurate at low/mid latitudes (the Singapore sample is near
 * the equator); degrades toward the poles. `centerLat` drives the correction.
 *
 * `poiTable` is a fixed internal table name (never user input). `refGeomExpr`
 * must come from refGeomFrom*Expr (already number/id-validated).
 */
export function nearbyPlacesSql(opts: {
  refGeomExpr: string;
  centerLat: number;
  poiTable: string;
  k: number;
}): string {
  const { refGeomExpr, centerLat, poiTable, k } = opts;
  const poiMetric = toMetric("ST_Point(p.lng, p.lat)");
  const refMetric = toMetric("ref.geom");
  const distKm = `ST_Distance(${poiMetric}, ${refMetric}) * ${cosLat(num(centerLat))} / 1000`;
  return `WITH ref AS (SELECT ${refGeomExpr} AS geom)
          SELECT p.osm_id AS osm_id,
                 p.name AS name,
                 p.tags::VARCHAR AS tags,
                 ST_AsGeoJSON(ST_Point(p.lng, p.lat)) AS geom,
                 ${distKm} AS dist_km
          FROM ${poiTable} p, ref
          ORDER BY dist_km
          LIMIT ${num(k)}`;
}

/**
 * Select POIs that fall INSIDE a reference area (polygon), ordered by distance to
 * the area's center, returning the closest `k`. For an area query containment is
 * the answer, so distance is omitted (`NULL`) — every result is, by definition,
 * within the area. `refGeomExpr` must come from refGeomFrom*Expr (id/number-safe).
 */
export function placesWithinSql(opts: {
  refGeomExpr: string;
  centerLng: number;
  centerLat: number;
  poiTable: string;
  k: number;
}): string {
  const { refGeomExpr, centerLng, centerLat, poiTable, k } = opts;
  const poi = "ST_Point(p.lng, p.lat)";
  const center = `ST_Point(${num(centerLng)}, ${num(centerLat)})`;
  return `WITH ref AS (SELECT ${refGeomExpr} AS geom)
          SELECT p.osm_id AS osm_id,
                 p.name AS name,
                 p.tags::VARCHAR AS tags,
                 ST_AsGeoJSON(${poi}) AS geom,
                 NULL AS dist_km
          FROM ${poiTable} p, ref
          WHERE ST_Within(${poi}, ref.geom)
          ORDER BY ST_Distance_Sphere(${poi}, ${center})
          LIMIT ${num(k)}`;
}

/**
 * Nearest-edge distance (km) between two reference geometries, plus the SHORTEST
 * line between them (nearest point to nearest point) as GeoJSON, so the connector
 * the caller draws matches the measured distance — a centroid-to-centroid line
 * would mislead for lines/polygons. Distance is measured edge-to-edge in metric
 * (EPSG:3857) with the cos(latitude) correction (connector midpoint latitude),
 * consistent with the buffer/nearby math. `geomA`/`geomB` come from
 * refGeomFrom*Expr (already id/number-validated).
 */
export function distanceBetweenSql(geomAExpr: string, geomBExpr: string): string {
  return `WITH a AS (SELECT ${geomAExpr} AS g),
               b AS (SELECT ${geomBExpr} AS g),
               s AS (
                 SELECT a.g AS ga, b.g AS gb, ST_ShortestLine(a.g, b.g) AS conn
                 FROM a, b
               )
          SELECT ST_Distance(${toMetric("ga")}, ${toMetric("gb")})
                   * ${cosLat("ST_Y(ST_Centroid(conn))")} / 1000 AS dist_km,
                 ST_AsGeoJSON(conn) AS line
          FROM s`;
}

/** Transform a 4326 geometry expression into EPSG:3857 (metric) for distance math. */
function toMetric(geom: string): string {
  return `ST_Transform(${geom}, 'EPSG:4326', 'EPSG:3857', always_xy := true)`;
}

/** cos(latitude) for the Mercator scale correction, clamped so it never hits 0 near the poles. */
function cosLat(latDegExpr: string): string {
  return `greatest(cos(radians(${latDegExpr})), 0.01)`;
}

/** k nearest features to (lng, lat), optionally excluding reference ids. */
export function nearestNeighborsSql(
  lng: number,
  lat: number,
  k: number,
  excludeIds: readonly number[] = [],
  kinds?: readonly string[],
): string {
  const dist = `ST_Distance_Sphere(ST_Centroid(geom), ST_Point(${num(lng)}, ${num(lat)}))`;
  const preds: string[] = [];
  if (excludeIds.length) preds.push(`id NOT IN (${idList(excludeIds)})`);
  const kp = kindPredicate(kinds);
  if (kp) preds.push(kp);
  const where = preds.length ? `WHERE ${preds.join(" AND ")}` : "";
  return `SELECT ${geojsonCols()}, ${dist} AS dist_m
          FROM features ${where}
          ORDER BY dist_m
          LIMIT ${num(k)}`;
}

/** Point features contained within any of the given polygon ids. */
export function pointInPolygonSql(
  polygonIds: readonly number[],
  kinds?: readonly string[],
): string {
  const kp = kindPredicate(kinds, "f");
  const visible = kp ? `AND ${kp}` : "";
  return `SELECT ${geojsonCols("f")}
          FROM features f
          WHERE f.kind IN ('Point', 'MultiPoint') ${visible}
            AND EXISTS (
              SELECT 1 FROM features p
              WHERE p.id IN (${idList(polygonIds)})
                AND ST_Within(f.geom, p.geom)
            )`;
}
