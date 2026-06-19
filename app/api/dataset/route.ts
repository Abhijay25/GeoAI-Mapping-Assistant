import { NextResponse } from "next/server";
import { getAllFeatures, getDatasetSummary, loadFeatureCollection } from "@/lib/geo/duckdb";
import { IngestError, MAX_BYTES, parseFeatureCollection } from "@/lib/geo/ingest";
import { ensureSampleLoaded } from "@/lib/geo/sample";
import type { DatasetResponse } from "@/lib/types";

// DuckDB native bindings require the Node.js runtime (not Edge).
export const runtime = "nodejs";

/** GET — current dataset (loads the Singapore sample on first call). */
export async function GET(): Promise<NextResponse> {
  await ensureSampleLoaded();
  const [summary, geojson] = await Promise.all([
    getDatasetSummary(),
    getAllFeatures(),
  ]);
  return NextResponse.json({ summary, geojson } satisfies DatasetResponse);
}

/**
 * POST — ingest a GeoJSON FeatureCollection (raw body). Shared by the upload UI
 * and any programmatic caller. Replaces the active dataset.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_BYTES) {
      return NextResponse.json(
        { error: `File is too large. Limit is ${MAX_BYTES / 1_048_576} MB.` },
        { status: 413 },
      );
    }
    const text = await request.text();
    const fc = parseFeatureCollection(text);
    const summary = await loadFeatureCollection(fc);
    const geojson = await getAllFeatures();
    return NextResponse.json({ summary, geojson } satisfies DatasetResponse);
  } catch (error) {
    if (error instanceof IngestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Dataset ingestion failed:", error);
    return NextResponse.json(
      { error: "Failed to load dataset." },
      { status: 500 },
    );
  }
}
