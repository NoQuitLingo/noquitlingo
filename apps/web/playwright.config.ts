import { defineConfig, devices } from "@playwright/test";

const configuredPort = Number(process.env.LUMORALINGO_WEB_E2E_PORT ?? "5173");
if (
  !Number.isInteger(configuredPort) ||
  configuredPort < 1 ||
  configuredPort > 65_535
) {
  throw new Error("LUMORALINGO_WEB_E2E_PORT must be a valid TCP port");
}
const webBaseUrl = `http://127.0.0.1:${configuredPort}`;
const isolatedPortConfigured =
  process.env.LUMORALINGO_WEB_E2E_PORT !== undefined;
const reuseConfiguredServer =
  process.env.LUMORALINGO_WEB_E2E_REUSE_SERVER === "1";

export default defineConfig({
  testDir: "./e2e",
  // Browsers share one cold Vite transform server. Concurrent route imports
  // compete with rendering; serialize local hooks and CI consistently instead
  // of loosening assertions/timeouts. Capacity probes may override --workers.
  workers: 1,
  retries: 1,
  use: {
    baseURL: webBaseUrl,
    screenshot: "only-on-failure",
    trace: "on-first-retry",
    video: "retain-on-failure",
  },
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${configuredPort} --strictPort`,
    url: `${webBaseUrl}/login`,
    reuseExistingServer:
      !process.env.CI && (!isolatedPortConfigured || reuseConfiguredServer),
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
