import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["lib/**/*.test.ts"],
    // First run installs the DuckDB spatial extension (network download), which
    // can exceed the default 5s timeout.
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
