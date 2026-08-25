import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const HOST = "127.0.0.1";
const PORT = 4173;
const TARGET_URL = `http://${HOST}:${PORT}`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const desktopRoot = join(__dirname, "..");
const mainEntry = join(desktopRoot, "out", "main", "index.js");

function startFixtureServer() {
  const server = http.createServer((_, res) => {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(
      "<!doctype html><title>LumoraLingo Smoke</title><h1>desktop smoke ok</h1>",
    );
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, HOST, () => resolve(server));
  });
}

async function runDesktopSmoke() {
  const userDataDir = mkdtempSync(join(tmpdir(), "lumoralingo-desktop-smoke-"));
  let electronApp;

  try {
    const localMediaPath = join(userDataDir, "smoke-local-audio.mp3");
    writeFileSync(localMediaPath, Buffer.from("ID3lumoralingo-smoke-audio"));

    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        "--disable-gpu",
        "--disable-gpu-compositing",
        "--disable-software-rasterizer",
        "--disable-dev-shm-usage",
        `--user-data-dir=${userDataDir}`,
        mainEntry,
      ],
      env: {
        ...process.env,
        LUMORALINGO_DESKTOP_WEB_URL: TARGET_URL,
        LUMORALINGO_DESKTOP_BACKEND_MODE: "off",
        LUMORALINGO_DESKTOP_AUTO_UPDATE: "false",
        LUMORALINGO_DESKTOP_TRAY: "false",
        LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        LUMORALINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        LUMORALINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    const window = await electronApp.firstWindow();
    await window.waitForFunction(
      (targetUrl) =>
        window.location.href === `${targetUrl}/` &&
        document.querySelector("h1")?.textContent === "desktop smoke ok",
      TARGET_URL,
      { timeout: 30000 },
    );

    const runtimeInfo = await window.evaluate(async () =>
      window.lumoraDesktop?.getRuntimeInfo
        ? window.lumoraDesktop.getRuntimeInfo()
        : null,
    );

    assert(runtimeInfo, "runtime info should be exposed through preload");
    assert.equal(runtimeInfo.appUrl, TARGET_URL);
    assert.equal(runtimeInfo.backendMode, "off");

    const activityCaptureEnabled = await window.evaluate(async () =>
      window.lumoraDesktop?.getActivityCaptureEnabled
        ? window.lumoraDesktop.getActivityCaptureEnabled()
        : null,
    );
    assert.equal(
      activityCaptureEnabled,
      false,
      "Activity capture must remain disabled by default",
    );
    assert.equal(
      electronApp.windows().length,
      1,
      "Context Inspector must not create a window while disabled",
    );

    const localMediaResult = await window.evaluate(async (mediaPath) => {
      const mediaUrl =
        await window.lumoraDesktop?.createLocalMediaUrl?.(mediaPath);
      if (!mediaUrl) {
        return { ok: false, reason: "no-url" };
      }

      const response = await fetch(mediaUrl, {
        headers: { Range: "bytes=0-2" },
      });
      return {
        ok: response.ok,
        mediaUrl,
        status: response.status,
        contentRange: response.headers.get("content-range"),
        body: await response.text(),
      };
    }, localMediaPath);

    assert.equal(localMediaResult.ok, true);
    assert.match(
      localMediaResult.mediaUrl,
      /^lumoralingo-media:\/\/local-audio\//,
    );
    assert.equal(localMediaResult.status, 206);
    assert.match(localMediaResult.contentRange || "", /^bytes 0-2\//);
    assert.equal(localMediaResult.body, "ID3");
  } finally {
    if (electronApp) {
      await electronApp.close();
    }
    rmSync(userDataDir, { force: true, recursive: true });
  }
}

const server = await startFixtureServer();

try {
  await runDesktopSmoke();
  process.stdout.write("Desktop smoke test passed.\n");
} finally {
  await new Promise((resolve) => server.close(resolve));
}
