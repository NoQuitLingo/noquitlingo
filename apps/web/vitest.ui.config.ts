import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: false,
    include: ["src/**/*.behavior.test.{ts,tsx}"],
    pool: "threads",
    // Keep jsdom/SQLite fixture pressure bounded; retain assertion deadlines.
    maxWorkers: Math.min(4, Math.max(1, availableParallelism() - 1)),
    setupFiles: ["./src/test/setup.ts"],
  },
});
