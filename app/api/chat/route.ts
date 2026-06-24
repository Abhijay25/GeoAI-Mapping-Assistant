import { convertToModelMessages, stepCountIs, streamText, type UIMessage } from "ai";
import { getModel } from "@/lib/llm/model";
import { buildSystemPrompt } from "@/lib/llm/prompt";
import { buildTools } from "@/lib/llm/tools";
import { isGeometryClass } from "@/lib/geo/geometry-filter";

// DuckDB (via the tools) needs the Node.js runtime.
export const runtime = "nodejs";
export const maxDuration = 60;

interface ChatRequest {
  messages: UIMessage[];
  selectedIds?: number[];
  selectedLabels?: string[];
  /** Active map filter (Points/Lines/Polygons buttons) scoping every dataset query. */
  visibleClasses?: string[];
}

export async function POST(request: Request): Promise<Response> {
  const { messages, selectedIds = [], selectedLabels = [], visibleClasses = [] } =
    (await request.json()) as ChatRequest;
  // Validate against the allowlist before anything reaches a SQL builder.
  const activeClasses = visibleClasses.filter(isGeometryClass);

  // Keep only the last few messages so a small local model isn't overwhelmed by a
  // long history (the system prompt + current request carry what matters).
  const recent = messages.slice(-3);

  const result = streamText({
    model: getModel(),
    system: buildSystemPrompt({ selectedIds, selectedLabels }),
    messages: await convertToModelMessages(recent),
    tools: buildTools(selectedIds, activeClasses),
    // Stop after the tool call + execution — do NOT make a second model call for
    // a final sentence. The tool result is streamed to the client, which renders
    // its own result card (summary + list). Skipping the second generation removes
    // the long post-result "thinking" hang on a slow local model.
    stopWhen: stepCountIs(1),
  });

  return result.toUIMessageStreamResponse();
}
