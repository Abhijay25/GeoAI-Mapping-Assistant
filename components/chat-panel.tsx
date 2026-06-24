"use client";

import { useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import type { FeatureCollection, Geometry } from "geojson";
import type { FeatureProperties, OperationResult } from "@/lib/types";

interface ChatPanelProps {
  selectedIds: number[];
  selectedLabels: string[];
  /** Active map filter (Points/Lines/Polygons) — scopes queries server-side. */
  visibleClasses: string[];
  /** Transient result (pins/polygons) — replaced each query. */
  onResult: (geojson: FeatureCollection<Geometry, FeatureProperties>) => void;
  /** Buffer overlay — persisted/accumulated across queries. */
  onBuffer: (geojson: FeatureCollection<Geometry, FeatureProperties>) => void;
}

const SUGGESTIONS = [
  "Show all points within 5km of this location",
  "Add a buffer of 10km around these features",
  "Calculate the 3 nearest neighbors for these points",
];

/** Pull an OperationResult out of a tool message part, if present. */
function readToolResult(part: unknown): OperationResult | null {
  if (typeof part !== "object" || part === null) return null;
  const p = part as { type?: string; state?: string; output?: unknown };
  if (!p.type?.startsWith("tool-") || p.state !== "output-available") return null;
  const out = p.output;
  if (typeof out === "object" && out !== null && "geojson" in out) {
    return out as OperationResult;
  }
  return null;
}

/** Pull an error message out of a failed tool part (e.g. a disambiguation prompt). */
function readToolError(part: unknown): string | null {
  if (typeof part !== "object" || part === null) return null;
  const p = part as { type?: string; state?: string; errorText?: string };
  if (!p.type?.startsWith("tool-") || p.state !== "output-error") return null;
  return p.errorText && p.errorText.trim() ? p.errorText : "The operation failed.";
}

/** Every tool result in the conversation, tagged by its stable tool-call id. */
function collectToolResults(
  messages: UIMessage[],
): { id: string; result: OperationResult }[] {
  const out: { id: string; result: OperationResult }[] = [];
  for (const m of messages) {
    for (const part of m.parts) {
      const result = readToolResult(part);
      const id = (part as { toolCallId?: string }).toolCallId;
      if (result && typeof id === "string") out.push({ id, result });
    }
  }
  return out;
}

/**
 * Strip tool-call JSON / function-call syntax a weak model may leak into its
 * prose, so the chat shows clean text instead of raw `{"name":...}` fragments.
 */
function cleanText(text: string): string {
  return text
    .replace(/<\/?(?:tool_call|function_call|tool|function)[^>]*>/gi, "")
    .replace(/\{[^{}]*"(?:name|tool|arguments|parameters)"[^{}]*\}/gi, "")
    .replace(/^\s*(?:assistant|tool)\s*:\s*/i, "")
    .trim();
}

export function ChatPanel({
  selectedIds,
  selectedLabels,
  visibleClasses,
  onResult,
  onBuffer,
}: ChatPanelProps) {
  const { messages, sendMessage, status } = useChat();
  const [input, setInput] = useState("");
  const appliedRef = useRef<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  const busy = status === "submitted" || status === "streaming";

  // Push every NEW tool result to the map. A single turn may emit several (e.g.
  // two buffers with different radii), so we apply each unseen tool-call id once.
  // Buffers persist via onBuffer; everything else is a transient result.
  useEffect(() => {
    for (const { id, result } of collectToolResults(messages)) {
      if (appliedRef.current.has(id)) continue;
      appliedRef.current.add(id);
      const isBuffer = result.geojson.features.some(
        (f) => f.properties?.kind === "buffer",
      );
      if (isBuffer) onBuffer(result.geojson);
      else onResult(result.geojson);
    }
  }, [messages, onResult, onBuffer]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  const submit = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    // Clear the previous transient result (e.g. a distance line) up front, so it
    // disappears on the next prompt even if that prompt only yields a buffer.
    onResult({ type: "FeatureCollection", features: [] });
    void sendMessage(
      { text: trimmed },
      { body: { selectedIds, selectedLabels, visibleClasses } },
    );
    setInput("");
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden rounded-lg border border-slate-800 bg-slate-900/60">
      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        {messages.length === 0 && (
          <div className="space-y-2">
            <p className="text-xs text-slate-400">Try a query:</p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => submit(s)}
                className="block w-full rounded-md bg-slate-800/70 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-700"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={m.role === "user" ? "text-right" : "text-left"}>
            <MessageBubble message={m} />
          </div>
        ))}

        {busy && <p className="text-xs text-slate-500">Thinking…</p>}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(input);
        }}
        className="flex gap-2 border-t border-slate-800 p-3"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about the map…"
          className="flex-1 rounded-md bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-sky-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </div>
  );
}

function MessageBubble({ message }: { message: UIMessage }) {
  return (
    <div
      className={`inline-block max-w-[90%] rounded-lg px-3 py-2 ${
        message.role === "user"
          ? "bg-sky-600/80 text-white"
          : "bg-slate-800 text-slate-100"
      }`}
    >
      {message.parts.map((part, i) => {
        if (part.type === "text") {
          const text = cleanText(part.text);
          return text ? <span key={i}>{text}</span> : null;
        }
        const error = readToolError(part);
        if (error) {
          return (
            <p key={i} className="text-xs text-rose-300">
              ⚠ {error}
            </p>
          );
        }
        const result = readToolResult(part);
        if (result) {
          return (
            <div key={i} className="text-xs text-emerald-300">
              <p>{result.summary}</p>
              {(() => {
                const items = result.geojson.features
                  .map((f) => f.properties)
                  .filter(
                    (p): p is FeatureProperties =>
                      !!p &&
                      p.kind !== "buffer" &&
                      p.kind !== "distance" &&
                      // OSM "nearby" places are shown as clickable pins on the map,
                      // not duplicated as a list in chat.
                      p.kind !== "nearby" &&
                      typeof p.name === "string",
                  )
                  .slice(0, 10);
                return items.length > 0 ? (
                  <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-slate-200">
                    {items.map((p, idx) => (
                      <li key={idx}>
                        <span>{p.name as string}</span>
                        {typeof p.distanceKm === "number" && (
                          <span className="text-slate-400">
                            {" · "}
                            {(p.distanceKm as number).toFixed(1)} km
                          </span>
                        )}
                      </li>
                    ))}
                  </ol>
                ) : null;
              })()}
              {result.coverageCaveat && (
                <p className="mt-1 text-amber-300">⚠ {result.coverageCaveat}</p>
              )}
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}
