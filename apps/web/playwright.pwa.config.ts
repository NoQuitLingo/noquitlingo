import { defineConfig, devices } from "@playwright/test";

// The PWA gate intentionally runs the production build, not Vite's dev server.
const port = 5193;
export default defineConfig({
  testDir: "./e2e-pwa",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    serviceWorkers: "allow",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `node ../../node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/client-cache-upgrade.js`,
    reuseExistingServer: false,
  },
  projects: [{ name: "chromium-pwa", use: { ...devices["Desktop Chrome"] } }],
});
