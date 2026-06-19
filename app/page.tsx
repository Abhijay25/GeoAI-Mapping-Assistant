"use client";

import { useCallback, useEffect, useState } from "react";
import type { FeatureCollection, Geometry } from "geojson";
import { MapView } from "@/components/map-view";
import { UploadDropzone } from "@/components/upload-dropzone";
import { ChatPanel } from "@/components/chat-panel";
import type { Bbox, DatasetResponse, DatasetSummary, FeatureProperties } from "@/lib/types";

const EMPTY: FeatureCollection<Geometry, FeatureProperties> = {
  type: "FeatureCollection",
  features: [],
};

export default function Home() {
  const [dataset, setDataset] = useState(EMPTY);
  const [bbox, setBbox] = useState<Bbox | null>(null);
  const [summary, setSummary] = useState<DatasetSummary | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [result, setResult] = useState<FeatureCollection<Geometry, FeatureProperties> | null>(
    null,
  );
  // Buffers persist across queries (transient results live in `result`). Each
  // buffer gets an incrementing `bufferIndex` so the map can color them apart.
  const [buffers, setBuffers] = useState<FeatureCollection<Geometry, FeatureProperties>>(EMPTY);

  const applyDataset = useCallback((data: DatasetResponse) => {
    setDataset(data.geojson);
    setBbox(data.summary.bbox);
    setSummary(data.summary);
    setSelectedIds([]);
    setResult(null);
    setBuffers(EMPTY);
  }, []);

  const addBuffer = useCallback(
    (geojson: FeatureCollection<Geometry, FeatureProperties>) => {
      setBuffers((prev) => {
        // A buffer around the same target (refKey) replaces the previous one, so
        // "make it 7km" edits the existing buffer rather than stacking a new ring.
        const incomingKeys = new Set(
          geojson.features.map((f) => f.properties?.refKey).filter(Boolean),
        );
        const kept = prev.features.filter(
          (f) => !incomingKeys.has(f.properties?.refKey),
        );
        const combined = [...kept, ...geojson.features];
        const tagged = combined.map((f, i) => ({
          ...f,
          properties: { ...f.properties, bufferIndex: i },
        }));
        return { type: "FeatureCollection", features: tagged };
      });
    },
    [],
  );

  useEffect(() => {
    void fetch("/api/dataset")
      .then((r) => r.json() as Promise<DatasetResponse>)
      .then(applyDataset)
      .catch(() => undefined);
  }, [applyDataset]);

  const toggleSelect = useCallback((id: number) => {
    setSelectedIds((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
    );
  }, []);

  const selectedLabels = dataset.features
    .filter((f) => typeof f.id === "number" && selectedIds.includes(f.id))
    .map((f) => {
      const name = (f.properties?.name as string) ?? `#${f.id}`;
      return `${name} [${f.geometry?.type ?? "?"}]`;
    });

  return (
    <main className="flex h-full">
      <section className="relative flex-1">
        <MapView
          dataset={dataset}
          datasetBbox={bbox}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          result={result}
          buffers={buffers}
        />
      </section>

      <aside className="flex w-96 flex-col gap-4 overflow-y-auto border-l border-slate-800 bg-slate-900/80 p-4">
        <header>
          <h1 className="text-lg font-semibold">GeoAI Mapping Assistant</h1>
          <p className="text-xs text-slate-400">
            Ask in natural language; results render on the map.
          </p>
        </header>

        <UploadDropzone onLoaded={applyDataset} />

        {summary && (
          <div className="rounded-lg bg-slate-800/60 p-3 text-xs text-slate-300">
            <p>
              <span className="font-medium text-slate-100">{summary.featureCount}</span> features
              · {summary.geometryTypes.join(", ") || "—"}
            </p>
          </div>
        )}

        <div className="rounded-lg bg-slate-800/60 p-3 text-xs">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium text-slate-100">Selection</span>
            {selectedIds.length > 0 && (
              <button
                onClick={() => setSelectedIds([])}
                className="text-slate-400 hover:text-slate-200"
              >
                clear
              </button>
            )}
          </div>
          {selectedIds.length === 0 ? (
            <p className="text-slate-400">Click features on the map to select them.</p>
          ) : (
            <p className="text-amber-300">{selectedLabels.join(", ")}</p>
          )}
        </div>

        <ChatPanel
          selectedIds={selectedIds}
          selectedLabels={selectedLabels}
          onResult={setResult}
          onBuffer={addBuffer}
        />
      </aside>
    </main>
  );
}
