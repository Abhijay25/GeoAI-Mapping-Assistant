import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { getMockModel } from "@/lib/llm/mock-model";

/**
 * Provider-agnostic model selection, driven by env so the LLM can be hot-swapped
 * without code changes:
 *   LLM_PROVIDER=ollama (default) -> local model via Ollama's OpenAI-compatible API
 *   LLM_PROVIDER=openai           -> OpenAI (e.g. gpt-4.1-mini)
 *   LLM_PROVIDER=mock             -> deterministic offline stand-in (see mock-model.ts)
 *
 * We use the chat-completions API (`.chat()`) for both real providers, since Ollama
 * implements that surface (not OpenAI's newer Responses API).
 */
export function getModel(): LanguageModel {
  const provider = process.env.LLM_PROVIDER ?? "ollama";

  if (provider === "mock") {
    return getMockModel();
  }

  if (provider === "openai") {
    const openai = createOpenAI({ apiKey: process.env.OPENAI_API_KEY });
    return openai.chat(process.env.OPENAI_MODEL ?? "gpt-4.1-mini");
  }

  const ollama = createOpenAI({
    baseURL: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434/v1",
    apiKey: "ollama", // Ollama ignores the key but the SDK requires a value
    name: "ollama",
  });
  return ollama.chat(process.env.OLLAMA_MODEL ?? "qwen2.5:3b");
}
