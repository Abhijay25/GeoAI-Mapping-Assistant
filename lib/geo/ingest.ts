import type { FeatureCollection, Geometry } from "geojson";
import type { FeatureProperties } from "@/lib/types";

/** Pragmatic MVP limits. */
export const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_FEATURES = 50_000;

const SUPPORTED_GEOMETRY_TYPES = new Set([
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
]);

/** Thrown for any bad input; carries an HTTP status for the route to use. */
export class IngestError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "IngestError";
  }
}

/**
 * Validate and parse a GeoJSON FeatureCollection string.
 * Assumes EPSG:4326 (the GeoJSON default); rejects any other declared CRS.
 * Throws IngestError on any problem.
 */
export function parseFeatureCollection(
  text: string,
  byteSize = Buffer.byteLength(text, "utf8"),
): FeatureCollection<Geometry, FeatureProperties> {
  if (byteSize > MAX_BYTES) {
    throw new IngestError(
      `File is too large (${(byteSize / 1_048_576).toFixed(1)} MB). Limit is ${MAX_BYTES / 1_048_576} MB.`,
      413,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new IngestError("File is not valid JSON.");
  }

  if (!isRecord(parsed) || parsed.type !== "FeatureCollection") {
    throw new IngestError("GeoJSON must be a FeatureCollection.");
  }

  rejectNon4326Crs(parsed.crs);

  const features = parsed.features;
  if (!Array.isArray(features) || features.length === 0) {
    throw new IngestError("FeatureCollection has no features.");
  }
  if (features.length > MAX_FEATURES) {
    throw new IngestError(
      `Too many features (${features.length}). Limit is ${MAX_FEATURES}.`,
      413,
    );
  }

  for (const [i, feature] of features.entries()) {
    if (!isRecord(feature) || feature.type !== "Feature") {
      throw new IngestError(`Feature ${i} is not a valid GeoJSON Feature.`);
    }
    const geometry = feature.geometry;
    if (!isRecord(geometry) || typeof geometry.type !== "string") {
      throw new IngestError(`Feature ${i} is missing a geometry.`);
    }
    if (!SUPPORTED_GEOMETRY_TYPES.has(geometry.type)) {
      throw new IngestError(
        `Feature ${i} has unsupported geometry type "${geometry.type}".`,
      );
    }
    if (geometry.type === "GeometryCollection") {
      if (!Array.isArray(geometry.geometries)) {
        throw new IngestError(`Feature ${i} has invalid or empty coordinates.`);
      }
    } else {
      if (
        !Array.isArray(geometry.coordinates) ||
        geometry.coordinates.length === 0
      ) {
        throw new IngestError(`Feature ${i} has invalid or empty coordinates.`);
      }
    }
  }

  return parsed as unknown as FeatureCollection<Geometry, FeatureProperties>;
}

function rejectNon4326Crs(crs: unknown): void {
  if (!isRecord(crs)) return; // no crs member -> default WGS84, fine
  const name =
    isRecord(crs.properties) && typeof crs.properties.name === "string"
      ? crs.properties.name
      : "";
  const ok = /CRS84|4326/i.test(name);
  if (!ok) {
    throw new IngestError(
      `Unsupported coordinate system "${name}". Data must be in EPSG:4326 (WGS84).`,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
