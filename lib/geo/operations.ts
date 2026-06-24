import type { Feature, FeatureCollection, Geometry, Point, Polygon } from "geojson";
import {
  getConnection,
  getDatasetSummary,
  rowsToFeatureCollection,
} from "@/lib/geo/duckdb";
import { queryExceedsCoverage } from "@/lib/geo/bbox";
import {
  bufferByIdsSql,
  bufferPointSql,
  distanceBetweenSql,
  kindPredicate,
  nearbyPlacesSql,
  nearestNeighborsSql,
  placesWithinSql,
  pointInPolygonSql,
  refGeomFromIdsExpr,
  refGeomFromPointExpr,
  resolveCenterFromIdsSql,
  resolveRefMetaFromIdsSql,
  withinDistanceSql,
} from "@/lib/geo/sql";
import { fetchNearbyPlaces } from "@/lib/geo/overpass";
import type { FeatureProperties, OperationResult, OsmTags } from "@/lib/types";

/** A reference target for an operation: an explicit point or a set of feature ids. */
export type Reference =
  | { kind: "point"; lng: number; lat: number }
  | { kind: "features"; ids: number[] };

const EMPTY_FC: FeatureCollection<Geometry, FeatureProperties> = {
  type: "FeatureCollection",
  features: [],
};

async function queryFeatures(
  sql: string,
): Promise<FeatureCollection<Geometry, FeatureProperties>> {
  const conn = await getConnection();
  const reader = await conn.runAndReadAll(sql);
  return rowsToFeatureCollection(reader.getRowObjectsJson());
}

/** Resolve a reference to a single center [lng, lat]; throws if it can't be resolved. */
async function resolveCenter(
  ref: Reference,
): Promise<[number, number]> {
  if (ref.kind === "point") return [ref.lng, ref.lat];
  const conn = await getConnection();
  const reader = await conn.runAndReadAll(resolveCenterFromIdsSql(ref.ids));
  const row = reader.getRowObjectsJson()[0];
  if (!row || row.lng === null || row.lat === null) {
    throw new Error(
      "Could not resolve the referenced feature(s) — are any selected?",
    );
  }
  return [Number(row.lng), Number(row.lat)];
}

/** Center + extent metadata for a reference, used to dispatch area vs. point queries. */
interface RefMeta {
  lng: number;
  lat: number;
  /** EPSG:4326 area (degrees²); > 0 only for polygonal references. */
  area: number;
  /** Ground distance (m) from centroid to bbox corner — a radius covering the geometry. */
  coverM: number;
}

async function resolveRefMeta(ref: Reference): Promise<RefMeta> {
  if (ref.kind === "point") {
    return { lng: ref.lng, lat: ref.lat, area: 0, coverM: 0 };
  }
  const conn = await getConnection();
  const reader = await conn.runAndReadAll(resolveRefMetaFromIdsSql(ref.ids));
  const row = reader.getRowObjectsJson()[0];
  if (!row || row.lng === null || row.lat === null) {
    throw new Error(
      "Could not resolve the referenced feature(s) — are any selected?",
    );
  }
  return {
    lng: Number(row.lng),
    lat: Number(row.lat),
    area: row.area != null ? Number(row.area) : 0,
    coverM: row.cover_m != null ? Number(row.cover_m) : 0,
  };
}

/** Resolve feature ids by a `name` property (case-insensitive contains). Parameterized. */
export async function findFeatureIdsByName(
  name: string,
  kinds?: readonly string[],
): Promise<number[]> {
  const conn = await getConnection();
  const kp = kindPredicate(kinds);
  const reader = await conn.runAndReadAll(
    `SELECT id FROM features
     WHERE lower(json_extract_string(props, '$.name')) LIKE '%' || lower($1) || '%'
       ${kp ? `AND ${kp}` : ""}`,
    { 1: name },
  );
  return reader.getRowObjectsJson().map((r) => Number(r.id));
}

export interface FeatureMatch {
  id: number;
  name: string;
}

/** Outcome of resolving a free-text location phrase against the dataset. */
export type ResolveResult =
  | { status: "ok"; matches: FeatureMatch[] }
  | { status: "none" }
  | { status: "ambiguous"; matches: FeatureMatch[] };

/** Initials of each word in a name, lowercased (for acronym matching). */
function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Features whose `name` property contains `fragment` (case-insensitive). */
async function matchFeaturesByName(
  fragment: string,
  kinds?: readonly string[],
): Promise<FeatureMatch[]> {
  const conn = await getConnection();
  const kp = kindPredicate(kinds);
  const reader = await conn.runAndReadAll(
    `SELECT id, json_extract_string(props, '$.name') AS name
       FROM features
      WHERE json_extract_string(props, '$.name') IS NOT NULL
        AND lower(json_extract_string(props, '$.name')) LIKE '%' || lower($1) || '%'
        ${kp ? `AND ${kp}` : ""}
      ORDER BY id`,
    { 1: fragment },
  );
  return reader
    .getRowObjectsJson()
    .filter((r): r is { id: number; name: string } => typeof r.name === "string")
    .map((r) => ({ id: Number(r.id), name: r.name }));
}

/** Match an acronym (e.g. "USS") against the initials of each feature's name. */
async function matchFeaturesByAcronym(
  query: string,
  kinds?: readonly string[],
): Promise<FeatureMatch[]> {
  const acronym = query.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  if (acronym.length < 2 || acronym.length > 6) return [];
  const conn = await getConnection();
  const kp = kindPredicate(kinds);
  const reader = await conn.runAndReadAll(
    `SELECT id, json_extract_string(props, '$.name') AS name
       FROM features
      WHERE json_extract_string(props, '$.name') IS NOT NULL
        ${kp ? `AND ${kp}` : ""}
      ORDER BY id`,
  );
  return reader
    .getRowObjectsJson()
    .filter((r): r is { id: number; name: string } => typeof r.name === "string")
    .filter((r) => initials(r.name) === acronym)
    .map((r) => ({ id: Number(r.id), name: r.name }));
}

/**
 * Resolve a free-text location phrase to dataset feature(s) — the automation the
 * AI is meant to provide instead of relying on manual selection. Matches by name
 * fragment ("garden" → any garden), then falls back to matching the phrase against
 * the acronym (initials) of each dataset feature's name. This resolves an
 * abbreviation like "USS" to "Universal Studios Singapore" ONLY when that name is
 * actually present in the loaded data — no hardcoded dictionary to drift from the
 * dataset and mislead the model on other files. Disambiguation rule: 1–2 matches
 * resolve directly; more than 2 is ambiguous so the caller asks for specifics.
 */
export async function resolveFeatureQuery(
  query: string,
  kinds?: readonly string[],
): Promise<ResolveResult> {
  let matches = await matchFeaturesByName(query, kinds);
  if (matches.length === 0) {
    matches = await matchFeaturesByAcronym(query, kinds);
  }
  if (matches.length === 0) return { status: "none" };
  if (matches.length <= 2) return { status: "ok", matches };
  return { status: "ambiguous", matches };
}

/** Straight-line (nearest-edge) distance in km between two referenced features. */
export async function distanceBetween(
  a: Reference,
  b: Reference,
): Promise<OperationResult> {
  const geomA =
    a.kind === "point"
      ? refGeomFromPointExpr(a.lng, a.lat)
      : refGeomFromIdsExpr(a.ids);
  const geomB =
    b.kind === "point"
      ? refGeomFromPointExpr(b.lng, b.lat)
      : refGeomFromIdsExpr(b.ids);
  const conn = await getConnection();
  const reader = await conn.runAndReadAll(distanceBetweenSql(geomA, geomB));
  const row = reader.getRowObjectsJson()[0];
  if (!row || row.dist_km == null || typeof row.line !== "string") {
    return {
      geojson: EMPTY_FC,
      summary: "Could not measure the distance — are both features present?",
    };
  }
  const distKm = Number(row.dist_km);
  // The connector is the SHORTEST line between the two geometries (nearest point to
  // nearest point), so it matches the reported distance — for a line/polygon this is
  // the closest point on it, not its centroid.
  const line: Feature<Geometry, FeatureProperties> = {
    type: "Feature",
    properties: { kind: "distance", distanceKm: distKm, name: `${distKm.toFixed(2)} km` },
    geometry: JSON.parse(row.line as string) as Geometry,
  };
  return {
    geojson: { type: "FeatureCollection", features: [line] },
    summary: `The distance between the two features is ${distKm.toFixed(2)} km.`,
  };
}

/** Features within `radiusKm` of the referenced location. */
export async function withinDistance(
  ref: Reference,
  radiusKm: number,
  kinds?: readonly string[],
): Promise<OperationResult> {
  const [lng, lat] = await resolveCenter(ref);
  const excludeIds = ref.kind === "features" ? ref.ids : [];
  const geojson = await queryFeatures(
    withinDistanceSql(lng, lat, radiusKm * 1000, excludeIds, kinds),
  );
  const { bbox } = await getDatasetSummary();
  const coverageCaveat =
    queryExceedsCoverage([lng, lat], radiusKm, bbox) ?? undefined;
  const n = geojson.features.length;
  const summary =
    n === 0
      ? `No features found within ${radiusKm} km of the reference location.`
      : `Found ${n} feature${n === 1 ? "" : "s"} within ${radiusKm} km of the reference location.`;
  return { geojson, summary, coverageCaveat };
}

/** Buffer polygons of `radiusKm` around the referenced location/features. */
export async function bufferFeatures(
  ref: Reference,
  radiusKm: number,
): Promise<OperationResult> {
  const meters = radiusKm * 1000;
  let geojson: FeatureCollection<Geometry, FeatureProperties>;
  if (ref.kind === "point") {
    const conn = await getConnection();
    const reader = await conn.runAndReadAll(
      bufferPointSql(ref.lng, ref.lat, meters),
    );
    geojson = toBufferFC(reader.getRowObjectsJson(), radiusKm, {
      lng: ref.lng,
      lat: ref.lat,
    });
  } else {
    const conn = await getConnection();
    const reader = await conn.runAndReadAll(bufferByIdsSql(ref.ids, meters));
    geojson = toBufferFC(reader.getRowObjectsJson(), radiusKm);
  }
  const n = geojson.features.length;
  const summary =
    n === 0
      ? `No geometry to buffer — is anything selected?`
      : `Created a ${radiusKm} km buffer around ${n} feature${n === 1 ? "" : "s"}.`;
  return { geojson, summary };
}

function toBufferFC(
  rows: ReadonlyArray<Record<string, unknown>>,
  radiusKm: number,
  pointRef?: { lng: number; lat: number },
): FeatureCollection<Geometry, FeatureProperties> {
  const features: Feature<Geometry, FeatureProperties>[] = rows
    .filter((r) => typeof r.geom === "string")
    .map((r) => {
      const sourceId = r.source_id !== undefined ? Number(r.source_id) : null;
      // Stable identity for a buffer's target, so a follow-up ("make it 7km")
      // around the same feature/point REPLACES the buffer instead of stacking.
      const refKey =
        sourceId != null
          ? `feat:${sourceId}`
          : pointRef
            ? `pt:${pointRef.lng.toFixed(5)},${pointRef.lat.toFixed(5)}`
            : "pt";
      return {
        type: "Feature" as const,
        properties: { kind: "buffer", radiusKm, sourceId, refKey },
        geometry: JSON.parse(r.geom as string) as Polygon,
      };
    });
  return { type: "FeatureCollection", features };
}

/** Internal table holding the most recent Overpass fetch (replaced each call). */
const POI_TABLE = "overpass_pois";

/**
 * Find real-world OSM places of `category` near the referenced location/feature.
 *
 * Combines two sources in DuckDB: Overpass POIs (loaded into a temp table) and
 * the reference geometry from the loaded dataset. DuckDB ranks the POIs by true
 * nearest-edge distance to the reference and returns the closest `k`.
 */
export async function findNearbyPlaces(
  ref: Reference,
  category: string,
  k: number,
  radiusKm = 10,
): Promise<OperationResult> {
  const { lng, lat, area, coverM } = await resolveRefMeta(ref);
  // A polygonal reference is an AREA query: return places CONTAINED in it, not
  // ranked by distance (every POI inside it would otherwise read as ~0 km). A
  // point/line reference keeps the nearest-edge ranking within `radiusKm`.
  const isArea = area > 1e-12;
  // Fetch wide enough to cover the whole polygon (centroid->corner + margin) for
  // an area query; otherwise bound the search by the requested radius.
  const fetchMeters = isArea ? Math.max(coverM * 1.15, 500) : radiusKm * 1000;
  const places = await fetchNearbyPlaces([lng, lat], fetchMeters, category);

  if (places.length === 0) {
    return {
      geojson: EMPTY_FC,
      summary: isArea
        ? `No ${category} found within the selected area.`
        : `No ${category} found within ${radiusKm} km — try a larger radius or a different category.`,
    };
  }

  const conn = await getConnection();
  await conn.run(
    `CREATE OR REPLACE TEMP TABLE ${POI_TABLE} (osm_id BIGINT, name VARCHAR, tags JSON, lng DOUBLE, lat DOUBLE);`,
  );
  const insert = await conn.prepare(
    `INSERT INTO ${POI_TABLE} VALUES ($1, $2, $3::JSON, $4, $5);`,
  );
  await conn.run("BEGIN TRANSACTION;");
  try {
    for (const place of places) {
      insert.bind([place.osmId, place.name, JSON.stringify(place.tags), place.lng, place.lat]);
      await insert.run();
    }
    await conn.run("COMMIT;");
  } catch (e) {
    await conn.run("ROLLBACK;");
    throw e;
  }

  const refGeomExpr =
    ref.kind === "point"
      ? refGeomFromPointExpr(ref.lng, ref.lat)
      : refGeomFromIdsExpr(ref.ids);
  const sql = isArea
    ? placesWithinSql({ refGeomExpr, centerLng: lng, centerLat: lat, poiTable: POI_TABLE, k })
    : nearbyPlacesSql({ refGeomExpr, centerLat: lat, poiTable: POI_TABLE, k });
  const reader = await conn.runAndReadAll(sql);
  const geojson = toNearbyFC(reader.getRowObjectsJson(), category);

  const n = geojson.features.length;
  const verb = n === 1 ? "has" : "have";
  // `category` is used verbatim (it may already be plural) to avoid "restaurantss".
  // Results render as clickable pins on the map (name/categories/location in a
  // popup), so the chat message stays brief and just points the user at the map.
  if (isArea) {
    return {
      geojson,
      summary: `${n} ${category} within the selected area ${verb} been located on the map.`,
    };
  }
  return {
    geojson,
    summary: `The ${n} nearest ${category} ${verb} been located on the map.`,
  };
}

function toNearbyFC(
  rows: ReadonlyArray<Record<string, unknown>>,
  category: string,
): FeatureCollection<Geometry, FeatureProperties> {
  const features: Feature<Geometry, FeatureProperties>[] = rows
    .filter((r) => typeof r.geom === "string")
    .map((r) => ({
      type: "Feature",
      properties: {
        kind: "nearby",
        source: "osm",
        category,
        name: typeof r.name === "string" ? r.name : null,
        osmId: r.osm_id != null ? Number(r.osm_id) : null,
        distanceKm: r.dist_km != null ? Number(r.dist_km) : null,
        // Raw OSM tags, surfaced so the map popup can show categories (amenity,
        // cuisine, shop, …) and any other detail OSM provides for the place.
        tags: parseOsmTags(r.tags),
      },
      geometry: JSON.parse(r.geom as string) as Point,
    }));
  return { type: "FeatureCollection", features };
}

/** Parse the JSON `tags` column (VARCHAR) into an OsmTags bag; safe on bad input. */
function parseOsmTags(value: unknown): OsmTags {
  if (typeof value !== "string") return {};
  try {
    const obj: unknown = JSON.parse(value);
    return obj !== null && typeof obj === "object" ? (obj as OsmTags) : {};
  } catch {
    return {};
  }
}

/** k nearest features to the referenced location. */
export async function nearestNeighbors(
  ref: Reference,
  k: number,
  kinds?: readonly string[],
): Promise<OperationResult> {
  const [lng, lat] = await resolveCenter(ref);
  const excludeIds = ref.kind === "features" ? ref.ids : [];
  const geojson = await queryFeatures(
    nearestNeighborsSql(lng, lat, k, excludeIds, kinds),
  );
  const n = geojson.features.length;
  const coverageCaveat =
    n < k
      ? `Only ${n} feature${n === 1 ? "" : "s"} are available in the dataset, fewer than the ${k} requested.`
      : undefined;
  const summary =
    n === 0
      ? "No neighboring features found."
      : `Found the ${n} nearest feature${n === 1 ? "" : "s"} to the reference location.`;
  return { geojson, summary, coverageCaveat };
}

/** Point features contained within the referenced polygon(s). */
export async function pointsInPolygon(
  polygonIds: number[],
  kinds?: readonly string[],
): Promise<OperationResult> {
  if (polygonIds.length === 0) {
    return {
      geojson: EMPTY_FC,
      summary: "No polygon selected to test points against.",
    };
  }
  const geojson = await queryFeatures(pointInPolygonSql(polygonIds, kinds));
  const n = geojson.features.length;
  const summary =
    n === 0
      ? "No points fall within the selected polygon(s)."
      : `Found ${n} point${n === 1 ? "" : "s"} within the selected polygon(s).`;
  return { geojson, summary };
}
