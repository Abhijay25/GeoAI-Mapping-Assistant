import { tool } from "ai";
import { z } from "zod";
import {
  bufferFeatures,
  distanceBetween,
  findNearbyPlaces,
  nearestNeighbors,
  pointsInPolygon,
  resolveFeatureQuery,
  withinDistance,
  type Reference,
} from "@/lib/geo/operations";
import {
  classesToKinds,
  intersectKinds,
  kindsForClass,
  type GeometryClass,
} from "@/lib/geo/geometry-filter";
import { getDatasetSummary } from "@/lib/geo/duckdb";

/**
 * Guard against a model hallucinating coordinates on the wrong continent. A point
 * is "plausible" if it falls within the dataset bbox expanded by one full span on
 * each side. Far-off coords are only overridden when there's a selection to fall
 * back to (see resolveRef); with no data loaded we can't judge, so allow it.
 */
async function coordsArePlausible(lng: number, lat: number): Promise<boolean> {
  const { bbox } = await getDatasetSummary();
  if (!bbox) return true;
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const mLng = (maxLng - minLng) || 0.1;
  const mLat = (maxLat - minLat) || 0.1;
  return (
    lng >= minLng - mLng &&
    lng <= maxLng + mLng &&
    lat >= minLat - mLat &&
    lat <= maxLat + mLat
  );
}

/** Convert a user-supplied distance to kilometers (the operation boundary unit). */
function toKm(radius: number, unit: "km" | "m"): number {
  return unit === "m" ? radius / 1000 : radius;
}

/**
 * Build the tool set for one request, closing over the current selection so
 * "this/these/selected" resolve without the model having to pass ids.
 *
 * `visibleClasses` is the active map filter (Points/Lines/Polygons buttons). When
 * set, it scopes EVERY dataset query and name lookup to those geometry kinds, so a
 * hidden type is invisible to the model — querying it simply finds nothing.
 */
export function buildTools(selectedIds: number[], visibleClasses: GeometryClass[] = []) {
  const visibleKinds = classesToKinds(visibleClasses);
  /** Resolve a reference from optional ids/name/coords, else the current selection. */
  async function resolveRef(args: {
    featureIds?: number[];
    featureName?: string;
    lng?: number;
    lat?: number;
  }): Promise<Reference> {
    // Explicit ids target specific selected features (e.g. "buffer the polygon"
    // when several features are selected). Most precise, so checked first.
    if (args.featureIds && args.featureIds.length > 0) {
      return { kind: "features", ids: args.featureIds };
    }
    if (args.featureName) {
      // Resolve the phrase the user typed: expand abbreviations, match by name
      // fragment, fall back to acronyms, and ask to disambiguate if too broad.
      const r = await resolveFeatureQuery(args.featureName, visibleKinds);
      if (r.status === "none") {
        throw new Error(`No feature matching "${args.featureName}" was found.`);
      }
      if (r.status === "ambiguous") {
        throw new Error(
          `"${args.featureName}" matches several features: ${r.matches
            .map((m) => m.name)
            .join(", ")}. Which one do you mean?`,
        );
      }
      return { kind: "features", ids: r.matches.map((m) => m.id) };
    }
    if (typeof args.lng === "number" && typeof args.lat === "number") {
      // If the model invented far-off coordinates but the user has a selection,
      // trust the selection instead of searching the wrong place.
      if (selectedIds.length > 0 && !(await coordsArePlausible(args.lng, args.lat))) {
        return { kind: "features", ids: selectedIds };
      }
      return { kind: "point", lng: args.lng, lat: args.lat };
    }
    if (selectedIds.length > 0) {
      return { kind: "features", ids: selectedIds };
    }
    throw new Error(
      "No location given. Ask the user to select a feature on the map or provide coordinates.",
    );
  }

  // `coerce` makes the schema tolerant of weak models that emit numbers as
  // strings (e.g. "103.82"), which would otherwise fail validation.
  const locationFields = {
    featureIds: z
      .array(z.coerce.number().int())
      .optional()
      .describe(
        "Ids of specific selected features to target, taken from the selection list. " +
          "Use to act on ONE feature among several selected (e.g. only the polygon).",
      ),
    featureName: z
      .coerce.string()
      .optional()
      .describe("Name of a feature to use as the reference, if the user named one."),
    lng: z.coerce.number().optional().describe("Longitude of an explicit reference point."),
    lat: z.coerce.number().optional().describe("Latitude of an explicit reference point."),
  };

  // Distance is given as the user stated it (value + unit); we convert to km
  // server-side so the weak local model never does the arithmetic (it gets unit
  // conversions wrong, e.g. turning "5240 m" into 0.524 km).
  const radiusFields = {
    radius: z.coerce
      .number()
      .positive()
      .describe("The distance value exactly as the user gave it — do NOT convert units."),
    unit: z
      .enum(["km", "m"])
      .default("km")
      .describe("Unit of `radius`: 'm' for meters, 'km' for kilometers, matching the user."),
  };

  return {
    find_features_within_distance: tool({
      description:
        "Find all dataset features within a given distance (in kilometers) of a place. " +
        "Give the place name in featureName, or omit it to use the current selection.",
      inputSchema: z.object({
        ...radiusFields,
        ...locationFields,
      }),
      execute: async ({ radius, unit, ...loc }) =>
        withinDistance(await resolveRef(loc), toKm(radius, unit), visibleKinds),
    }),

    create_buffer: tool({
      description:
        "Draw a buffer ring of a given radius (in kilometers) around ONE place/feature. " +
        "For different radii on different features, call this once per feature with that " +
        "feature's name in featureName (or its id in featureIds) and its own radius/unit.",
      inputSchema: z.object({
        ...radiusFields,
        ...locationFields,
      }),
      execute: async ({ radius, unit, ...loc }) =>
        bufferFeatures(await resolveRef(loc), toKm(radius, unit)),
    }),

    find_nearest_features: tool({
      description:
        "Find the K nearest DATASET features to a place. Give the place in featureName, or " +
        "omit it to use the current selection. If the user asks for a specific kind of feature " +
        "(e.g. 'nearest POINT feature', 'closest polygon'), set geometryType. NOT for measuring " +
        "distance between two named features — use measure_distance_between_features for that.",
      inputSchema: z.object({
        k: z.coerce.number().int().positive().describe("How many nearest features to return."),
        geometryType: z
          .enum(["point", "line", "polygon"])
          .optional()
          .describe(
            "Restrict results to this geometry kind, only if the user named one " +
              "(point/line/polygon). Omit to consider all kinds.",
          ),
        ...locationFields,
      }),
      execute: async ({ k, geometryType, ...loc }) => {
        const kinds = intersectKinds(
          visibleKinds,
          geometryType ? kindsForClass(geometryType) : undefined,
        );
        return nearestNeighbors(await resolveRef(loc), k, kinds);
      },
    }),

    measure_distance_between_features: tool({
      description:
        "Measure the distance in kilometers between TWO named features (e.g. 'how far is the " +
        "river trail from the park'). Give both feature names.",
      inputSchema: z.object({
        fromFeature: z
          .coerce.string()
          .describe("Name of the first feature."),
        toFeature: z
          .coerce.string()
          .describe("Name of the second feature."),
      }),
      execute: async ({ fromFeature, toFeature }) =>
        distanceBetween(
          await resolveRef({ featureName: fromFeature }),
          await resolveRef({ featureName: toFeature }),
        ),
    }),

    find_real_world_places: tool({
      description:
        "Find real-world places from OpenStreetMap (e.g. restaurants, hospitals, schools, " +
        "supermarkets, parks) near or inside a place/feature. Use this for places NOT in the " +
        "loaded dataset. Give the place in featureName, or omit it to use the current selection.",
      inputSchema: z.object({
        category: z
          .coerce.string()
          .describe(
            "Kind of place to search for, keeping any qualifier, e.g. 'italian restaurant', " +
              "'hospital', 'school', 'supermarket', 'park'.",
          ),
        k: z.coerce
          .number()
          .int()
          .positive()
          .default(5)
          .describe("How many places to return (default 5)."),
        radius: z.coerce
          .number()
          .positive()
          .optional()
          .describe("Search radius bound, value as the user gave it (default 10 km)."),
        unit: z
          .enum(["km", "m"])
          .default("km")
          .describe("Unit of `radius`: 'm' or 'km', matching the user."),
        ...locationFields,
      }),
      execute: async ({ category, k, radius, unit, ...loc }) =>
        findNearbyPlaces(
          await resolveRef(loc),
          category,
          k,
          radius != null ? toKm(radius, unit) : 10,
        ),
    }),

    find_points_inside_area: tool({
      description:
        "Find dataset point features contained within polygon(s). Give the polygon name in " +
        "featureName, or omit it to use the current selection.",
      inputSchema: z.object({
        featureName: locationFields.featureName,
      }),
      execute: async ({ featureName }) => {
        const ref = await resolveRef({ featureName });
        // pointsInPolygon takes polygon feature ids; a point reference can't define an area.
        if (ref.kind !== "features") {
          throw new Error("Select a polygon (or name one) to test points against.");
        }
        return pointsInPolygon(ref.ids, visibleKinds);
      },
    }),
  };
}
