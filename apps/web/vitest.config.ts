import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    pool: "threads",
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
