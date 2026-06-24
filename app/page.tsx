"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FeatureCollection, Geometry } from "geojson";
import { MapView } from "@/components/map-view";
import { UploadDropzone } from "@/components/upload-dropzone";
import { ChatPanel } from "@/components/chat-panel";
import { GeometryFilter } from "@/components/geometry-filter";
import { geometryClassOf, GEOMETRY_CLASSES, type GeometryClass } from "@/lib/geo/geometry-filter";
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
  // Active geometry-type filter (Points/Lines/Polygons). Empty = show everything.
  const [activeClasses, setActiveClasses] = useState<GeometryClass[]>([]);

  const toggleClass = useCallback((cls: GeometryClass) => {
    setActiveClasses((cur) =>
      cur.includes(cls) ? cur.filter((c) => c !== cls) : [...cur, cls],
    );
  }, []);

  const applyDataset = useCallback((data: DatasetResponse) => {
    setDataset(data.geojson);
    setBbox(data.summary.bbox);
    setSummary(data.summary);
    setSelectedIds([]);
    setResult(null);
    setBuffers(EMPTY);
    setActiveClasses([]);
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

  // The active filter scopes BOTH the map display and what chat can query, so the
  // visible set is the single working set. None/all selected = everything.
  const visibleDataset = useMemo(() => {
    if (activeClasses.length === 0 || activeClasses.length === GEOMETRY_CLASSES.length) {
      return dataset;
    }
    const features = dataset.features.filter((f) => {
      const cls = geometryClassOf(f.geometry?.type);
      return cls !== null && activeClasses.includes(cls);
    });
    return { type: "FeatureCollection" as const, features };
  }, [dataset, activeClasses]);

  // Selections of now-hidden features are dropped from what chat sees, so prompts
  // never act on a feature the user can't see.
  const visibleSelectedIds = useMemo(() => {
    const visible = new Set(
      visibleDataset.features
        .map((f) => f.id)
        .filter((id): id is number => typeof id === "number"),
    );
    return selectedIds.filter((id) => visible.has(id));
  }, [visibleDataset, selectedIds]);

  const selectedLabels = visibleDataset.features
    .filter((f) => typeof f.id === "number" && visibleSelectedIds.includes(f.id))
    .map((f) => {
      const name = (f.properties?.name as string) ?? `#${f.id}`;
      return `${name} [${f.geometry?.type ?? "?"}]`;
    });

  return (
    <main className="flex h-full">
      <section className="relative flex-1">
        <GeometryFilter active={activeClasses} onToggle={toggleClass} />
        <MapView
          dataset={visibleDataset}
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
          selectedIds={visibleSelectedIds}
          selectedLabels={selectedLabels}
          visibleClasses={activeClasses}
          onResult={setResult}
          onBuffer={addBuffer}
        />
      </aside>
    </main>
  );
}
