import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./src/test/setupNode.ts"],
    exclude: [
      ...configDefaults.exclude,
      "src/**/*.behavior.test.{ts,tsx}",
      "e2e/**",
    ],
  },
});
