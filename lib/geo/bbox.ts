import type { Bbox } from "@/lib/types";

/**
 * Pure geospatial math helpers — no DB, no deck.gl. Safe to import anywhere.
 */

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Great-circle distance in km between two [lng, lat] points. */
export function haversineKm(
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  const [lng1, lat1] = a;
  const [lng2, lat2] = b;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Center [lng, lat] of a bbox. */
export function bboxCenter(bbox: Bbox): [number, number] {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
}

/**
 * Decide whether a radius query around `center` reaches beyond the loaded
 * dataset's coverage. Returns a human-readable caveat string if so, else null.
 *
 * We have no information outside the dataset bbox, so a circle that extends past
 * it can only ever return partial results — the caller must surface this rather
 * than presenting the result as complete.
 */
export function queryExceedsCoverage(
  center: readonly [number, number],
  radiusKm: number,
  bbox: Bbox | null,
): string | null {
  if (!bbox) return null;
  const [lng, lat] = center;
  const [minLng, minLat, maxLng, maxLat] = bbox;

  const insideBbox =
    lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
  if (!insideBbox) {
    return (
      "The reference point lies outside the loaded dataset's coverage, so any " +
      "result is limited to whatever features happen to fall within the data extent."
    );
  }

  // Distance from the center to the nearest bbox edge: the largest radius that
  // still stays fully inside coverage.
  const toEdgeKm = Math.min(
    haversineKm(center, [maxLng, lat]),
    haversineKm(center, [minLng, lat]),
    haversineKm(center, [lng, maxLat]),
    haversineKm(center, [lng, minLat]),
  );

  if (radiusKm > toEdgeKm) {
    return (
      `The loaded dataset only covers about ${toEdgeKm.toFixed(1)} km from this ` +
      `point, but you asked for ${radiusKm} km. Results beyond the loaded extent ` +
      `are unavailable, so this answer may be incomplete.`
    );
  }
  return null;
}
