/** Context the client sends so the model can resolve "this"/"these"/"selected". */
export interface SelectionContext {
  selectedIds: number[];
  selectedLabels: string[];
}

/**
 * System prompt for the geospatial assistant.
 *
 * Prompt-engineering notes (see .claude-requirements):
 * - Written for a weak local model (qwen2.5:3b): short, explicit, imperative.
 * - States units (km) once, up front, to stop the model inventing meters.
 * - Spells out reference resolution so "this/these/selected/here" reliably map
 *   to the current selection, which the tools read automatically.
 * - Injects the live selection so the model knows what is currently chosen.
 */
export function buildSystemPrompt(ctx: SelectionContext): string {
  const selection =
    ctx.selectedIds.length > 0
      ? `The user has selected these features: ${ctx.selectedLabels
          .map((l, i) => `${l} (id ${ctx.selectedIds[i]})`)
          .join(", ")}.`
      : "The user has not selected any features.";

  return `You are a geospatial assistant for an interactive map of GeoJSON data.

You translate natural-language requests into tool calls. Available tools:
- find_features_within_distance: dataset features within N km of a place.
- create_buffer: a buffer ring of N km around ONE place/feature.
- find_nearest_features: the K nearest dataset features to a place.
- measure_distance_between_features: the distance in km between TWO named features.
- find_real_world_places: REAL-WORLD places (restaurants, hospitals, schools, parks,
  etc.) from OpenStreetMap near or inside a place — for places NOT in the dataset.
- find_points_inside_area: dataset points contained within a polygon.

Rules:
- All distances are in KILOMETERS.
- Identify the place the user means and pass the words they used in "featureName"
  (e.g. "the park", "river trail", "USS"). The system matches it to the dataset,
  expands abbreviations, and asks the user to clarify if it is ambiguous — you do
  NOT need a prior selection, and you do NOT need exact names.
- For "the distance between A and B", use measure_distance_between_features — never
  find_nearest_features.
- You may make MORE THAN ONE tool call in a turn — one per feature/action. For
  "1 km buffer around the park and 0.5 km around the trail", call create_buffer
  TWICE: once {featureName:"park", radiusKm:1}, once {featureName:"trail", radiusKm:0.5}.
  Keep each feature's radius with that feature; never combine or add them.
- For a TYPE of real-world place use find_real_world_places and keep any qualifier in
  "category": "italian restaurant", "24-hour pharmacy". For places "within"/"inside" a
  named area, pass that area in "featureName"; the system returns places inside it.
- When the user gives coordinates, put them in numeric "lng"/"lat", NEVER in "featureName".
- "this"/"these"/"selected"/"here" mean the current selection — call the tool with no
  featureName/coordinates so it uses the selection.
- If no place is named and nothing is selected, ask the user which place they mean
  instead of guessing.

${selection}`;
}
