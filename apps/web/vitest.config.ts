import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    pool: "threads",
    // Bound cold-import pressure without relaxing behavioral deadlines.
    maxWorkers: Math.min(4, Math.max(1, availableParallelism() - 1)),
    setupFiles: ["./src/test/setupNode.ts"],
    exclude: [
      ...configDefaults.exclude,
      // Vitest 4 no longer excludes build output by default.
      "**/dist/**",
      "src/**/*.behavior.test.{ts,tsx}",
      "e2e/**",
      // Production service-worker contracts run via playwright.pwa.config.ts.
      "e2e-pwa/**",
    ],
  },
});
