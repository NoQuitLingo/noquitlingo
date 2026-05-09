import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [
      ...configDefaults.exclude,
      "src/**/*.behavior.test.{ts,tsx}",
      "e2e/**",
    ],
  },
});
