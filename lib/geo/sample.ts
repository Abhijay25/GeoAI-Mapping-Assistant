import { readFile } from "node:fs/promises";
import path from "node:path";
import { getDatasetSummary, loadFeatureCollection } from "@/lib/geo/duckdb";
import { parseFeatureCollection } from "@/lib/geo/ingest";

/**
 * Load the bundled Singapore sample if no dataset is currently loaded.
 * Gives the app a working dataset out of the box.
 */
export async function ensureSampleLoaded(): Promise<void> {
  const summary = await getDatasetSummary();
  if (summary.featureCount > 0) return;
  const file = path.join(process.cwd(), "data", "sample.geojson");
  const text = await readFile(file, "utf8");
  await loadFeatureCollection(parseFeatureCollection(text));
}
