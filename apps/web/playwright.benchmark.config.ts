import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/** Explicit opt-in diagnostics; never adds timing assertions to the normal gate. */
export default defineConfig(base, {
  testDir: "./benchmarks",
  testMatch: "**/*.benchmark.ts",
  workers: 1,
  retries: 0,
  timeout: 180_000,
  use: { ...base.use, screenshot: "off", video: "off", trace: "off" },
});
