// Real Web/Electron UI driver for the synthetic process fixture. The caller
// replaces the environment before launch and owns backend/upstream lifecycle.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createPortProbe } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const input = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.match(input.backend, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(["enabled", "disabled", "self_hosted"].includes(input.phase));
const webRoot = join(root, "apps/web");
const desktopRoot = join(root, "apps/desktop");
const output = resolve(input.output);
mkdirSync(output, { recursive: true });
// Match the real Web command's cwd so PostCSS/Tailwind load its config.
process.chdir(webRoot);
const webRequire = createRequire(join(webRoot, "package.json"));
const {
  chromium,
  _electron: electron,
  expect,
} = webRequire("@playwright/test");
const { createServer, loadConfigFromFile } = await import(
  pathToFileURL(webRequire.resolve("vite"))
);
const { default: webConfig } = await import(
  pathToFileURL(join(webRoot, "vite.config.js"))
);
const proxy = Object.fromEntries(
  Object.entries(webConfig.server.proxy).map(([prefix, config]) => [
    prefix,
    {
      ...config,
      target:
        prefix === "/ws" ? input.backend.replace("http", "ws") : input.backend,
    },
  ]),
);
const portProbe = createPortProbe();
const port = await new Promise((resolvePort, reject) => {
  portProbe.once("error", reject);
  portProbe.listen(0, "127.0.0.1", () => {
    const { port: availablePort } = portProbe.address();
    portProbe.close((error) =>
      error ? reject(error) : resolvePort(availablePort),
    );
  });
});
const server = await createServer({
  ...webConfig,
  root: webRoot,
  configFile: false,
  envDir: false,
  cacheDir: join(output, "vite-cache"),
  optimizeDeps: { ...webConfig.optimizeDeps, entries: ["index.html"] },
  server: {
    ...webConfig.server,
    host: "127.0.0.1",
    port,
    strictPort: true,
    proxy,
  },
  plugins: [
    ...webConfig.plugins,
    {
      name: "usage-acceptance-ready",
      configureServer(vite) {
        vite.middlewares.use("/__usage_ready", (_request, response) => {
          response.end("usage-ui-ready");
        });
      },
    },
  ],
});
const evidence = {
  phase: input.phase,
  checks: [],
  errors: [],
  screenshots: [],
};
let browser;
let desktop;

async function prepare(page, client) {
  page.on("pageerror", (error) =>
    evidence.errors.push({ client, message: error.message }),
  );
  await page.context().route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["127.0.0.1", "localhost"].includes(url.hostname)
      ? route.continue()
      : route.abort("blockedbyclient");
  });
  await page.goto(base + "/__usage_ready");
  if (client === "desktop") {
    const info = await page.evaluate(() =>
      window.noQuitLingoDesktop.getRuntimeInfo(),
    );
    assert.equal(info.backendMode, "off");
    await page.evaluate(async () => {
      const settings = {
        desktopRuntimeMode: "cloud",
        backendBaseUrl: "",
        backendOverrideEnabled: false,
        cloudSyncEnabled: true,
        uiLocalePreference: "en-US",
      };
      assertSaved(
        await window.noQuitLingoDesktop.saveSettingsSnapshot(settings),
      );
      localStorage.setItem("user_settings", JSON.stringify(settings));
      function assertSaved(saved) {
        if (!saved) throw new Error("Desktop settings were not saved");
      }
    });
    evidence.checks.push("desktop.preload-and-cloud-runtime");
  }
  await page.evaluate((token) => {
    localStorage.setItem("access_token", token);
    localStorage.setItem("token_expiry", String(Date.now() + 3_600_000));
    const settings = JSON.parse(localStorage.getItem("user_settings") || "{}");
    localStorage.setItem(
      "user_settings",
      JSON.stringify({ ...settings, uiLocalePreference: "en-US" }),
    );
  }, input.token);
}

async function inspect(page, client) {
  await prepare(page, client);
  const usageRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/usage")
      usageRequests.push(request.url());
  });
  await page.goto(base + "/settings", { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("heading", { name: "Account Settings", exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByRole("region", { name: "Free plan", exact: true }),
  ).toHaveCount(0);
  evidence.checks.push(`${client}.settings-without-usage-panel-or-snapshot`);
  await page
    .getByRole("heading", { name: "Account Settings", exact: true })
    .scrollIntoViewIfNeeded();
  const settingsFile = join(output, `${client}-${input.phase}-settings.png`);
  await page.screenshot({ path: settingsFile, fullPage: true });
  evidence.screenshots.push(settingsFile);
  await page.goto(base + "/debug/voice-lab", { waitUntil: "domcontentloaded" });
  await expect(
    page.getByRole("heading", { name: "Voice Service Lab", exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("tablist")).toBeVisible();
  {
    const generate = page.getByRole("button", {
      name: "Generate speech",
      exact: true,
    });
    if (input.phase === "disabled") {
      await expect(generate).toBeEnabled();
      await page.getByLabel("Text to speak", { exact: true }).fill("Hello.");
      const rejected = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/speech-synthesis",
      );
      await generate.click();
      assert.equal((await rejected).status(), 503);
      await expect(
        page.getByText(
          "AI is temporarily unavailable. Reading and existing content remain available.",
          { exact: true },
        ),
      ).toBeVisible();
      evidence.checks.push(
        `${client}.disabled-generation-rejected-with-feedback`,
      );
    } else {
      await expect(generate).toBeEnabled({ timeout: 30_000 });
      await page.getByLabel("Text to speak", { exact: true }).fill("Hello.");
      const responseWait = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/speech-synthesis",
      );
      await generate.click();
      const speech = await responseWait;
      assert.equal(speech.status(), 200);
      await expect(
        page.getByRole("button", { name: "Replay", exact: true }),
      ).toBeVisible();
      assert.ok(speech.request().headers()["idempotency-key"]);
      evidence.checks.push(
        `${client}.real-speech-generation-and-idempotency-header`,
      );
    }
  }
  await page
    .getByRole("heading", { name: "Voice Service Lab", exact: true })
    .scrollIntoViewIfNeeded();
  const voiceFile = join(output, `${client}-${input.phase}-voice.png`);
  await page.screenshot({ path: voiceFile, fullPage: true });
  evidence.screenshots.push(voiceFile);
  assert.deepEqual(usageRequests, []);
}

let base;
try {
  await server.listen();
  base = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    locale: "en-US",
  });
  await inspect(page, "web");
  await browser.close();
  browser = undefined;
  if (input.desktop) {
    const desktopRequire = createRequire(join(desktopRoot, "package.json"));
    if (input.buildDesktop) {
      const { build } = await import(
        pathToFileURL(desktopRequire.resolve("electron-vite"))
      );
      const { config } = await loadConfigFromFile(
        { command: "build", mode: "test" },
        join(desktopRoot, "electron.vite.config.ts"),
      );
      await build({
        ...config,
        configFile: false,
        root: desktopRoot,
        main: { ...config.main, envDir: false },
        preload: { ...config.preload, envDir: false },
        renderer: { ...config.renderer, envDir: false },
      });
    }
    const main = join(desktopRoot, "out/main/index.js");
    assert.ok(
      existsSync(main),
      "Build the real Desktop shell before acceptance",
    );
    const profile = join(output, "desktop-profile");
    desktop = await electron.launch({
      executablePath: desktopRequire("electron"),
      args: ["--disable-gpu", `--user-data-dir=${profile}`, main],
      cwd: desktopRoot,
      env: {
        SystemRoot: "C:/Windows",
        WINDIR: "C:/Windows",
        PATH: "C:/Windows/System32;C:/Windows",
        TEMP: output,
        TMP: output,
        NOQUITLINGO_DESKTOP_WEB_URL: base + "/__usage_ready",
        NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
        NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
        NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        NOQUITLINGO_DESKTOP_TRAY: "false",
        NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
        NOQUITLINGO_DESKTOP_APP_DATA_DIR: profile,
      },
    });
    const window = await desktop.firstWindow();
    await window.setViewportSize({ width: 1440, height: 1000 });
    await inspect(window, "desktop");
  }
  assert.deepEqual(evidence.errors, []);
  evidence.passed = true;
} catch (error) {
  evidence.failure = error.stack;
  process.exitCode = 1;
} finally {
  await desktop?.close();
  await browser?.close();
  await server.close();
  writeFileSync(
    join(output, "ui-evidence.json"),
    JSON.stringify(evidence, null, 2) + "\n",
  );
  console.log(JSON.stringify(evidence, null, 2));
}
