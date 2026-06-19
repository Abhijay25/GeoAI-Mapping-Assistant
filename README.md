# GeoAI Mapping Assistant

An MVP that drives geospatial operations through natural language. You type a request, an LLM
translates it into a spatial operation (via tool-calling), DuckDB's Spatial extension computes
the result, and DeckGL renders source + result geometry on an interactive map.

## Stack

- **Next.js 16** (App Router, TypeScript) — single fullstack app, Node API routes
- **DuckDB** (`@duckdb/node-api`) + **Spatial** extension — server-side spatial SQL
- **Vercel AI SDK v6** — provider-agnostic LLM with structured tool-calling
- **deck.gl 9** + **MapLibre** (free CARTO basemap) — interactive map
- Data format: **GeoJSON** (EPSG:4326)

## Setup

```bash
yarn install
cp .env.example .env.local   # configure the LLM provider (see below)
yarn dev                     # http://localhost:3000  (uses webpack — see note)
```

The bundled Singapore sample loads automatically. Drag-and-drop a `.geojson` file (or
`POST` one to `/api/dataset`) to load your own data; the map refits to its extent.

> Dev/build run with `--webpack`: DuckDB's native addon does not bundle under Turbopack.

## LLM provider (hot-swappable via `.env.local`)

- `LLM_PROVIDER=ollama` (default) — local model via Ollama's OpenAI-compatible API.
  Requires Ollama running with a tool-capable model, e.g. `ollama pull qwen2.5:3b`.
- `LLM_PROVIDER=openai` + `OPENAI_API_KEY` — uses `gpt-4.1-mini`. More reliable tool-calling.

## Supported operations

| Ask | Tool | DuckDB |
| --- | --- | --- |
| "points within 5 km of this location" | `findWithinDistance` | `ST_Distance_Sphere` |
| "buffer of 10 km around these features" | `bufferFeatures` | `ST_Buffer` (metric projection) |
| "3 nearest neighbors for these points" | `findNearestNeighbors` | `ST_Distance_Sphere` + `LIMIT` |
| "points inside this polygon" | `pointsInPolygon` | `ST_Within` |

Reference a target by clicking features on the map (selection), naming them, or giving
coordinates. Queries that reach beyond the loaded data's extent return partial results with an
explicit coverage caveat.

## Commands

```bash
yarn dev        # run app (webpack)
yarn test       # vitest: SQL builders, operations, bbox/coverage, ingestion
yarn typecheck  # tsc --noEmit
yarn lint       # eslint
```

## Layout

See `.claude-project-map` for where modules live and `.claude-requirements` for design
decisions, geospatial approximations, and the prompt-engineering approach.
