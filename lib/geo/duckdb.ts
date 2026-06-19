import { DuckDBConnection } from "@duckdb/node-api";
import type { FeatureCollection, Geometry } from "geojson";
import type { Bbox, DatasetSummary, FeatureProperties, GeoFeature } from "@/lib/types";

/**
 * Server-only DuckDB access layer.
 *
 * Holds a single in-process DuckDB connection with the Spatial extension loaded.
 * The active dataset lives in a `features` table (id, kind, props, geom). This is an
 * MVP single-dataset model — loading a new FeatureCollection replaces the previous one.
 */

// Cache the connection across Next.js dev hot-reloads to avoid leaking instances.
const globalForDuckDB = globalThis as unknown as {
  __duckdbConn?: Promise<DuckDBConnection>;
};

async function initConnection(): Promise<DuckDBConnection> {
  const conn = await DuckDBConnection.create();
  // Spatial gives us ST_* functions + GeoJSON I/O. Installed once per process.
  await conn.run("INSTALL spatial;");
  await conn.run("LOAD spatial;");
  // Ensure the table always exists so summary/feature queries work before any
  // dataset is loaded (loadFeatureCollection replaces it via CREATE OR REPLACE).
  await conn.run(
    "CREATE TABLE IF NOT EXISTS features (id INTEGER, kind VARCHAR, props JSON, geom GEOMETRY);",
  );
  return conn;
}

export function getConnection(): Promise<DuckDBConnection> {
  if (!globalForDuckDB.__duckdbConn) {
    globalForDuckDB.__duckdbConn = initConnection();
  }
  return globalForDuckDB.__duckdbConn;
}

/**
 * Replace the active dataset with the given FeatureCollection.
 * Each feature is assigned a stable integer id (its index) so the client can
 * reference selections back to the server.
 */
export async function loadFeatureCollection(
  fc: FeatureCollection<Geometry, FeatureProperties>,
): Promise<DatasetSummary> {
  const conn = await getConnection();
  await conn.run(
    "CREATE OR REPLACE TABLE features (id INTEGER, kind VARCHAR, props JSON, geom GEOMETRY);",
  );

  const insert = await conn.prepare(
    "INSERT INTO features VALUES ($1, $2, $3::JSON, ST_GeomFromGeoJSON($4));",
  );
  await conn.run("BEGIN TRANSACTION;");
  try {
    for (let i = 0; i < fc.features.length; i++) {
      const feature = fc.features[i];
      if (!feature.geometry) continue; // skip null-geometry features
      insert.bind([
        i,
        feature.geometry.type,
        JSON.stringify(feature.properties ?? {}),
        JSON.stringify(feature.geometry),
      ]);
      await insert.run();
    }
    await conn.run("COMMIT;");
  } catch (e) {
    await conn.run("ROLLBACK;");
    throw e;
  }

  return getDatasetSummary();
}

/** Compute summary stats for the active dataset. */
export async function getDatasetSummary(): Promise<DatasetSummary> {
  const conn = await getConnection();
  const reader = await conn.runAndReadAll(
    `SELECT
       count(*)::INTEGER AS feature_count,
       list(DISTINCT kind) AS geometry_types,
       min(ST_XMin(geom)) AS min_lng,
       min(ST_YMin(geom)) AS min_lat,
       max(ST_XMax(geom)) AS max_lng,
       max(ST_YMax(geom)) AS max_lat
     FROM features;`,
  );
  const row = reader.getRowObjectsJson()[0];
  const featureCount = Number(row.feature_count ?? 0);
  const bbox: Bbox | null =
    featureCount > 0 &&
    row.min_lng !== null &&
    row.min_lat !== null &&
    row.max_lng !== null &&
    row.max_lat !== null
      ? [
          Number(row.min_lng),
          Number(row.min_lat),
          Number(row.max_lng),
          Number(row.max_lat),
        ]
      : null;
  const geometryTypes = Array.isArray(row.geometry_types)
    ? (row.geometry_types as unknown[]).map(String)
    : [];
  return { featureCount, geometryTypes, bbox };
}

/** Return the full active dataset as a GeoJSON FeatureCollection. */
export async function getAllFeatures(): Promise<
  FeatureCollection<Geometry, FeatureProperties>
> {
  const conn = await getConnection();
  const reader = await conn.runAndReadAll(
    "SELECT id, props::VARCHAR AS props, ST_AsGeoJSON(geom) AS geom FROM features ORDER BY id;",
  );
  return rowsToFeatureCollection(reader.getRowObjectsJson());
}

/** Shared helper: turn `{ id, props, geom }` rows into a FeatureCollection. */
export function rowsToFeatureCollection(
  rows: ReadonlyArray<Record<string, unknown>>,
): FeatureCollection<Geometry, FeatureProperties> {
  const features: GeoFeature[] = rows.map((row) => ({
    type: "Feature",
    id: Number(row.id),
    properties: parseJson<FeatureProperties>(row.props, {}),
    geometry: parseJson<Geometry>(row.geom, {
      type: "GeometryCollection",
      geometries: [],
    } as unknown as Geometry),
  }));
  return { type: "FeatureCollection", features };
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
