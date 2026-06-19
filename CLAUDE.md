# CLAUDE.md — GeoAI Mapping Assistant

Project-specific instructions. Inherits all global rules from `~/.claude/CLAUDE.md`
(yarn only, TS strict, no `any`, kebab-case files, run typecheck+lint after changes, rg/fd, etc.).

## What this is

MVP that lets a user drive geospatial operations on real-world GeoJSON via natural language.
LLM (Vercel AI SDK, tool-calling) → DuckDB Spatial → DeckGL visualization. Single Next.js app
(App Router, Node API routes). See `.claude-project-map` for where things live and
`.claude-requirements` for decisions/prompt-engineering notes.

## Stack (installed versions)

- Next.js 16 (App Router) / React 19 / Tailwind 4
- deck.gl 9 (`@deck.gl/react`, `@deck.gl/layers`) + maplibre-gl 5 + react-map-gl 8
- Vercel AI SDK **v6** (`ai`, `@ai-sdk/react`) + `@ai-sdk/openai` (also serves Ollama via
  OpenAI-compatible baseURL)
- `@duckdb/node-api` 1.5 + spatial extension
- zod 4, vitest 4, tsx

> AI SDK v6 and deck.gl/react APIs move fast — verify current signatures via context7 before
> writing against them, don't trust memory.

## Conventions

- DuckDB + LLM calls are **server-side only** (Node runtime API routes). Never ship the
  DuckDB native module or provider keys to the client.
- Geospatial SQL lives in `lib/geo/sql.ts` as **pure string builders** (unit-tested) — keep
  side-effecting DB calls in `operations.ts`/`duckdb.ts`.
- All geometry I/O is GeoJSON, CRS assumed **EPSG:4326**. Distances in **km** at the tool
  boundary, **meters** in SQL (`ST_Distance_Sphere`).
- Define shared types in `lib/types.ts`. No `Dict`/`any`.

## LLM provider (hot-swappable)

Driven by env (`.env.local`):
- `LLM_PROVIDER=ollama` (default) → local `qwen2.5:3b` at `http://localhost:11434/v1`
- `LLM_PROVIDER=openai` + `OPENAI_API_KEY` → `gpt-4.1-mini`

Model selection is centralized in `lib/llm/model.ts` — swap is one env var.

## Commands

- `yarn dev` — run app (needs Ollama running for default provider)
- `yarn typecheck` / `yarn lint` — must be clean before "done"
- `yarn test` — vitest (geo SQL builders + operations)

## Working notes

- Update `.claude-project-map` when adding/moving modules.
- Record non-obvious decisions + prompt-engineering iterations in `.claude-requirements`.
