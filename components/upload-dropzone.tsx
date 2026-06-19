"use client";

import { useCallback, useRef, useState } from "react";
import type { DatasetResponse } from "@/lib/types";

interface UploadDropzoneProps {
  onLoaded: (data: DatasetResponse) => void;
}

export function UploadDropzone({ onLoaded }: UploadDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upload = useCallback(
    async (file: File) => {
      setBusy(true);
      setError(null);
      try {
        const text = await file.text();
        const res = await fetch("/api/dataset", { method: "POST", body: text });
        const data = (await res.json()) as DatasetResponse | { error: string };
        if (!res.ok || "error" in data) {
          setError("error" in data ? data.error : "Upload failed.");
          return;
        }
        onLoaded(data);
      } catch {
        setError("Could not read or upload the file.");
      } finally {
        setBusy(false);
      }
    },
    [onLoaded],
  );

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) void upload(file);
    },
    [upload],
  );

  return (
    <div className="flex flex-col gap-2">
      <div
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`cursor-pointer rounded-lg border border-dashed px-4 py-3 text-center text-sm transition-colors ${
          dragging
            ? "border-sky-400 bg-sky-400/10 text-sky-200"
            : "border-slate-600 text-slate-400 hover:border-slate-400"
        }`}
      >
        {busy ? "Loading…" : "Drop a .geojson file or click to upload"}
        <input
          ref={inputRef}
          type="file"
          accept=".geojson,.json,application/geo+json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
            e.target.value = "";
          }}
        />
      </div>
      {error && <p className="text-xs text-rose-400">{error}</p>}
    </div>
  );
}
