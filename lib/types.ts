import type { Feature, FeatureCollection, Geometry } from "geojson";

/** Bounding box as [minLng, minLat, maxLng, maxLat] (EPSG:4326). */
export type Bbox = [number, number, number, number];

/** Properties bag for an ingested feature. Values are JSON-serializable. */
export type FeatureProperties = Record<string, unknown>;

/** A feature as stored/returned by the geo layer. `id` is always assigned by us. */
export type GeoFeature = Feature<Geometry, FeatureProperties> & { id: number };

/** Summary of the currently loaded dataset. */
export interface DatasetSummary {
  featureCount: number;
  /** Distinct geometry types present, e.g. ["Point", "Polygon"]. */
  geometryTypes: string[];
  /** Dataset extent, or null when empty. */
  bbox: Bbox | null;
}

/** Response shape for the dataset endpoint (GET current / POST upload). */
export interface DatasetResponse {
  summary: DatasetSummary;
  geojson: FeatureCollection<Geometry, FeatureProperties>;
}

/** OSM tag bag for an Overpass element. Values are always strings in OSM. */
export type OsmTags = Record<string, string>;

/**
 * A place returned by the Overpass API, normalized to a single point.
 * Ways/relations are collapsed to their representative center (`out center`).
 */
export interface OsmPlace {
  /** OSM element id (node/way/relation). Not globally unique across types. */
  osmId: number;
  /** Display name from the `name` tag, or a fallback derived from the category. */
  name: string;
  /** Raw OSM tags for the element. */
  tags: OsmTags;
  lng: number;
  lat: number;
}

/** Result returned by every geospatial operation. */
export interface OperationResult {
  /** Result features to render on the map. */
  geojson: FeatureCollection<Geometry, FeatureProperties>;
  /** Human-readable summary for the chat. */
  summary: string;
  /**
   * Set when the requested extent reached beyond the loaded dataset's coverage,
   * so results may be incomplete. Surfaced to the user, never silently dropped.
   */
  coverageCaveat?: string;
}
