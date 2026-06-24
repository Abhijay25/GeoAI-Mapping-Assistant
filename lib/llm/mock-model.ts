import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import type {
  LanguageModelV3,
  LanguageModelV3Prompt,
  LanguageModelV3StreamPart,
  LanguageModelV3Usage,
} from "@ai-sdk/provider";

/**
 * Deterministic stand-in for a well-behaved tool-calling model (LLM_PROVIDER=mock).
 *
 * The local qwen2.5:3b is unreliable at choosing tools and frequently emits bad
 * coordinates. To verify the *pipeline and rendering* in isolation — and to demo
 * offline without an API key — this model routes each prompt to the correct tool
 * with clean args using simple rules. Swap LLM_PROVIDER=anthropic for the real model.
 *
 * It deliberately never supplies lng/lat, so operations always resolve against the
 * user's current selection (avoiding the hallucinated-coordinate failure mode).
 */

const USAGE: LanguageModelV3Usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

interface ToolPlan {
  toolName: string;
  input: Record<string, unknown>;
}

/** Concatenate the text parts of the most recent user message. */
function latestUserText(prompt: LanguageModelV3Prompt): string {
  for (let i = prompt.length - 1; i >= 0; i--) {
    const msg = prompt[i];
    if (msg.role !== "user") continue;
    return msg.content
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join(" ");
  }
  return "";
}

/** Pull the summary out of the latest tool-result message, if any. */
function latestToolSummary(prompt: LanguageModelV3Prompt): string | null {
  for (let i = prompt.length - 1; i >= 0; i--) {
    const msg = prompt[i];
    if (msg.role !== "tool") continue;
    for (const part of msg.content) {
      if (part.type !== "tool-result") continue;
      const out = part.output;
      const value =
        out.type === "json" || out.type === "text" ? out.value : undefined;
      if (value && typeof value === "object" && "summary" in value) {
        const s = (value as { summary?: unknown }).summary;
        if (typeof s === "string") return s;
      }
    }
  }
  return null;
}

const CATEGORY_WORDS =
  /\b(restaurants?|bars?|pubs?|caf[eé]s?|coffee|hospitals?|clinics?|pharmac(?:y|ies)|schools?|universit(?:y|ies)|colleges?|supermarkets?|grocer(?:y|ies)|shops?|stores?|malls?|banks?|atms?|hotels?|hostels?|parks?|gardens?|gyms?|playgrounds?|police|fuel|petrol|gas station|bus stops?|stations?)\b/gi;

const NUM = /(\d+(?:\.\d+)?)/g;

/** Decide the tool + args for a user prompt (the "model" judgement, encoded). */
export function routeToTool(text: string): ToolPlan {
  const t = text.toLowerCase();
  // Distance value + unit as the user stated it; the tools convert to km.
  const distance = (() => {
    const km = t.match(/(\d+(?:\.\d+)?)\s*(?:km|kilometers?|kilometres?)\b/);
    if (km) return { radius: Number(km[1]), unit: "km" as const };
    const m = t.match(/(\d+(?:\.\d+)?)\s*(?:m|meters?|metres?)\b/);
    if (m) return { radius: Number(m[1]), unit: "m" as const };
    return undefined;
  })();
  // Explicit coordinates, if the user stated them (a real model would pass these).
  const coords = (() => {
    const lng = t.match(/(?:lng|long(?:itude)?)\s*[:=]?\s*(-?\d+(?:\.\d+)?)/);
    const lat = t.match(/(?:lat(?:itude)?)\s*[:=]?\s*(-?\d+(?:\.\d+)?)/);
    return lng && lat ? { lng: Number(lng[1]), lat: Number(lat[1]) } : undefined;
  })();
  // Strip the distance value so it isn't mistaken for k/coords below.
  const cleaned = t.replace(
    /-?\d+(?:\.\d+)?\s*(?:km|kilometers?|kilometres?|m|meters?|metres?)\b/g,
    " ",
  );
  const nums = [...cleaned.matchAll(NUM)].map((m) => Number(m[1]));
  const firstInt = nums.find((n) => Number.isInteger(n) && n <= 50);
  const loc = coords ?? {};

  // Real-world POI categories -> Overpass. Preserve "and"/"or" so the backend can
  // intersect/union categories (e.g. "restaurant or bar", "cafe and wifi").
  const cats = [...t.matchAll(CATEGORY_WORDS)].map((m) => m[0]);
  if (cats.length > 0 && !/buffer/.test(t)) {
    const conj = /\band\b/.test(t) ? " and " : " or ";
    // Keep a leading cuisine adjective if present (e.g. "italian restaurants").
    const adj = t.match(/\b(italian|chinese|japanese|indian|thai|korean|mexican|french|vegan|halal|vegetarian)\b/);
    const category =
      cats.length > 1
        ? cats.join(conj)
        : (adj ? `${adj[1]} ${cats[0]}` : cats[0]);
    const k = firstInt ?? 5;
    return {
      toolName: "find_real_world_places",
      input: { category, k, ...(distance ?? {}), ...loc },
    };
  }

  if (/buffer/.test(t)) {
    return {
      toolName: "create_buffer",
      input: { radius: distance?.radius ?? firstInt ?? 5, unit: distance?.unit ?? "km", ...loc },
    };
  }

  if (/distance between/.test(t)) {
    return { toolName: "measure_distance_between_features", input: {} };
  }

  if (/\b(nearest|closest|neighbou?rs?)\b/.test(t)) {
    return { toolName: "find_nearest_features", input: { k: firstInt ?? 3, ...loc } };
  }

  if (/\bpoints?\b/.test(t) && /\b(in|within|inside)\b/.test(t)) {
    return { toolName: "find_points_inside_area", input: {} };
  }

  // Default: features within a radius.
  return {
    toolName: "find_features_within_distance",
    input: { radius: distance?.radius ?? firstInt ?? 5, unit: distance?.unit ?? "km", ...loc },
  };
}

function buildChunks(prompt: LanguageModelV3Prompt): LanguageModelV3StreamPart[] {
  // Second step (after the tool ran): emit the tool's summary as the reply.
  const summary = latestToolSummary(prompt);
  if (summary !== null) {
    return [
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "txt" },
      { type: "text-delta", id: "txt", delta: summary },
      { type: "text-end", id: "txt" },
      { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: USAGE },
    ];
  }

  // First step: choose and emit the tool call.
  const plan = routeToTool(latestUserText(prompt));
  return [
    { type: "stream-start", warnings: [] },
    {
      type: "tool-call",
      toolCallId: `mock_${Date.now()}`,
      toolName: plan.toolName,
      input: JSON.stringify(plan.input),
    },
    { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage: USAGE },
  ];
}

/** Build the mock model. */
export function getMockModel(): LanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async ({ prompt }) => ({
      stream: simulateReadableStream({ chunks: buildChunks(prompt) }),
    }),
  });
}
