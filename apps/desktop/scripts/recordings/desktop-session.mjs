import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  getElectronTestSandboxArgs,
  inspectElectronRuntime,
} from "../electron-runtime-lib.mjs";

export const recordingReadyPath = "/__recording_ready";
const webRoot = fileURLToPath(new URL("../../../web/", import.meta.url));
const desktopMain = fileURLToPath(
  new URL("../../out/main/index.js", import.meta.url),
);

async function initializeCloudProfile(page, appOrigin) {
  await page.waitForURL((url) => url.origin === appOrigin);
  const runtime = await page.evaluate(async () => {
    const shell = window.noQuitLingoDesktop;
    if (!shell?.getRuntimeInfo) return null;
    const info = await shell.getRuntimeInfo();
    const settings = {
      desktopRuntimeMode: "cloud",
      backendBaseUrl: "",
      backendOverrideEnabled: false,
      cloudSyncEnabled: true,
      localMergeRequired: false,
    };
    const saved = await shell.saveSettingsSnapshot(settings);
    localStorage.setItem("user_settings", JSON.stringify(settings));
    return { appUrl: info.appUrl, saved };
  });
  assert(
    runtime?.saved && new URL(runtime.appUrl).origin === appOrigin,
    "The isolated Electron renderer could not initialize cloud mode",
  );
}

export async function withDesktopSession(
  { backendOrigin, scratch, environment, startBlank = false },
  usePage,
) {
  const runtime = inspectElectronRuntime();
  assert(
    runtime.ready,
    `Run desktop:runtime:ensure first. ${runtime.reasons.join(", ")}`,
  );
  assert(
    existsSync(desktopMain),
    "Build @noquitlingo/desktop before recording",
  );

  const originalDirectory = process.cwd();
  const viteEnvironment = {
    VITE_API_TARGET: backendOrigin,
    VITE_NOQUITLINGO_CLOUD_API_ORIGIN: backendOrigin,
  };
  const originalViteEnvironment = Object.fromEntries(
    Object.keys(viteEnvironment).map((name) => [name, process.env[name]]),
  );
  const userData = join(scratch, "user-data");
  const appData = join(scratch, "app-data");
  let server;
  let app;
  try {
    const requireFromWeb = createRequire(join(webRoot, "package.json"));
    // Tailwind resolves content relative to Vite's working directory.
    process.chdir(webRoot);
    Object.assign(process.env, viteEnvironment);
    const { createServer } = await import(
      pathToFileURL(requireFromWeb.resolve("vite")).href
    );
    server = await createServer({
      ...(startBlank && {
        plugins: [
          {
            name: "desktop-recording-bootstrap",
            configureServer(vite) {
              vite.middlewares.use(recordingReadyPath, (_req, res) => {
                res.setHeader("Content-Type", "text/html; charset=utf-8");
                res.end(
                  "<!doctype html><title>Desktop recording fixture</title>",
                );
              });
            },
          },
        ],
      }),
      root: webRoot,
      configFile: join(webRoot, "vite.config.js"),
      envDir: scratch,
      cacheDir: join(scratch, "vite-cache"),
      logLevel: "error",
      server: { host: "127.0.0.1", port: 0 },
    });
    await server.listen();
    const appOrigin = `http://127.0.0.1:${server.httpServer.address().port}`;
    for (const directory of [userData, appData]) mkdirSync(directory);

    const env = {
      ...environment,
      NOQUITLINGO_DESKTOP_WEB_URL: startBlank
        ? `${appOrigin}${recordingReadyPath}`
        : appOrigin,
      NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
      NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
      NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
      NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: appData,
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: userData,
    };
    delete env.NOQUITLINGO_DESKTOP_AUTO_LAUNCH;
    const { _electron: electron } = await import("playwright");
    app = await electron.launch({
      executablePath: runtime.executablePath,
      args: [
        ...getElectronTestSandboxArgs(),
        `--user-data-dir=${userData}`,
        desktopMain,
      ],
      chromiumSandbox: true,
      env,
    });
    const electronVersion = await app.evaluate(() => process.versions.electron);
    const page = await app.firstWindow();
    page.setDefaultTimeout(30_000);
    await initializeCloudProfile(page, appOrigin);
    return await usePage({ app, page, appOrigin, electronVersion });
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        await server?.close();
      } finally {
        for (const [name, value] of Object.entries(originalViteEnvironment)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        process.chdir(originalDirectory);
      }
    }
  }
}
