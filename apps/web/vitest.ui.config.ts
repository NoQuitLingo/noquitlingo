import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: false,
    include: ["src/**/*.behavior.test.{ts,tsx}"],
    pool: "threads",
    setupFiles: ["./src/test/setup.ts"],
  },
});
