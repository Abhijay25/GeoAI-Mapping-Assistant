/**
 * Geometry-type filtering shared by the UI buttons (display + working set) and the
 * prompt-driven `geometryType` tool arg. A logical class maps to the concrete
 * GeoJSON/DuckDB `kind` literals it covers. These literals are the ONLY geometry
 * strings ever interpolated into SQL (see sql.ts `kindPredicate`), so they must
 * stay a fixed allowlist — never pass user free-text through here.
 */

/** Logical geometry categories the UI/prompt can filter on. */
export type GeometryClass = "point" | "line" | "polygon";

export const GEOMETRY_CLASSES: readonly GeometryClass[] = ["point", "line", "polygon"];

const CLASS_KINDS: Record<GeometryClass, readonly string[]> = {
  point: ["Point", "MultiPoint"],
  line: ["LineString", "MultiLineString"],
  polygon: ["Polygon", "MultiPolygon"],
};

export function isGeometryClass(value: unknown): value is GeometryClass {
  return value === "point" || value === "line" || value === "polygon";
}

/** The logical class a GeoJSON geometry type belongs to (null for GeometryCollection). */
export function geometryClassOf(type: string | undefined): GeometryClass | null {
  if (!type) return null;
  for (const cls of GEOMETRY_CLASSES) {
    if (CLASS_KINDS[cls].includes(type)) return cls;
  }
  return null;
}

/** Concrete `kind` literals for a single logical class (for a prompt geometryType arg). */
export function kindsForClass(cls: GeometryClass): readonly string[] {
  return CLASS_KINDS[cls];
}

/**
 * Resolve a set of logical classes to the `kind` literals to filter on.
 * `undefined` means "no filter" (all types). No selection — or all three selected —
 * is treated as no filter.
 */
export function classesToKinds(
  classes: readonly GeometryClass[] | undefined,
): readonly string[] | undefined {
  if (!classes || classes.length === 0 || classes.length >= GEOMETRY_CLASSES.length) {
    return undefined;
  }
  return classes.flatMap((c) => CLASS_KINDS[c]);
}

/**
 * Intersect two optional kind filters (`undefined` = unconstrained). An empty array
 * result means an impossible combination (e.g. points-only visible + a polygon
 * request) and the caller should return no rows.
 */
export function intersectKinds(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!a) return b;
  if (!b) return a;
  return a.filter((k) => b.includes(k));
}
