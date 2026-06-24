"use client";

import type { GeometryClass } from "@/lib/geo/geometry-filter";

const OPTIONS: { cls: GeometryClass; label: string }[] = [
  { cls: "point", label: "Points" },
  { cls: "line", label: "Lines" },
  { cls: "polygon", label: "Polygons" },
];

interface GeometryFilterProps {
  active: GeometryClass[];
  onToggle: (cls: GeometryClass) => void;
}

/**
 * Top-left map overlay: toggle which geometry kinds are shown AND queryable.
 * Multi-select; none selected (or all three) means show everything. A type that
 * is off is hidden from the map and invisible to chat prompts.
 */
export function GeometryFilter({ active, onToggle }: GeometryFilterProps) {
  return (
    <div className="absolute left-3 top-3 z-10 flex gap-1 rounded-lg bg-slate-900/80 p-1 shadow-lg backdrop-blur">
      {OPTIONS.map(({ cls, label }) => {
        const on = active.includes(cls);
        return (
          <button
            key={cls}
            onClick={() => onToggle(cls)}
            aria-pressed={on}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              on
                ? "bg-sky-600 text-white"
                : "bg-slate-800/70 text-slate-300 hover:bg-slate-700"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
