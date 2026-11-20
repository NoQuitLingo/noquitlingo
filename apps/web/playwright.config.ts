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
  // Concurrent lazy route transforms compete with rendering. Keep local hooks
  // and CI serial even after the owned server has prepared the common shell.
  workers: 1,
  retries: 1,
  use: {
    baseURL: webBaseUrl,
    screenshot: "only-on-failure",
    trace: "on-first-retry",
    video: "retain-on-failure",
  },
  webServer: {
    command: `node ./scripts/playwright-vite.mjs ${configuredPort}`,
    url: `${webBaseUrl}/__playwright-ready`,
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
