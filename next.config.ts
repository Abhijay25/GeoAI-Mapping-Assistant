import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // DuckDB ships a native addon that must not be bundled — load it from
  // node_modules at runtime on the server instead.
  serverExternalPackages: ["@duckdb/node-api", "@duckdb/node-bindings"],
};

export default nextConfig;
