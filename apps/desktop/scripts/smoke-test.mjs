import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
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
assert.doesNotMatch(
  readFileSync(join(desktopRoot, "out", "preload", "index.js"), "utf8"),
  /require\(["']@noquitlingo\//,
  "Sandboxed preload cannot load external workspace packages",
);

function startFixtureServer(port) {
  const server = http.createServer((_, res) => {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(
      "<!doctype html><title>NoQuitLingo Smoke</title><h1>desktop smoke ok</h1>",
    );
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => resolve(server));
  });
}

async function runDesktopSmoke(rendererUrl) {
  const userDataDir = mkdtempSync(join(tmpdir(), "lumoralingo-desktop-smoke-"));
  let electronApp;

  try {
    const localMediaPath = join(userDataDir, "smoke-local-audio.mp3");
    writeFileSync(localMediaPath, Buffer.from("ID3lumoralingo-smoke-audio"));

    const env = { ...process.env };
    delete env.LUMORALINGO_DESKTOP_CONTEXT_INSPECTOR;
    delete env.LUMORALINGO_DESKTOP_AUTO_LAUNCH;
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
        ...env,
        LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        LUMORALINGO_DESKTOP_WEB_URL: TARGET_URL,
        ELECTRON_RENDERER_URL: rendererUrl,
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
      window.noQuitLingoDesktop?.getRuntimeInfo
        ? window.noQuitLingoDesktop.getRuntimeInfo()
        : null,
    );

    assert(runtimeInfo, "runtime info should be exposed through preload");
    assert.equal(runtimeInfo.appUrl, TARGET_URL);
    assert.equal(runtimeInfo.backendMode, "off");

    // Exercise the actual Electron SQLite/preload/protocol path. Node-only IPC
    // doubles cannot catch structured-clone or Chromium scheme registration bugs.
    const cacheScope = JSON.stringify([TARGET_URL, "smoke-cache"]);
    const coverResult = await window.evaluate(async (scope) => {
      const cache = window.noQuitLingoDesktop.mediaCache;
      const key = "a".repeat(64);
      const image = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
        ),
        (char) => char.charCodeAt(0),
      );
      const before = await cache.read(scope, key);
      const now = Date.now();
      const written = await cache.commit(
        {
          scope,
          key,
          mime: "image/png",
          bytes: image.byteLength,
          validatedAt: now,
          accessedAt: now,
          retainUntil: now + 86_400_000,
          etag: '"smoke-cover"',
        },
        image,
        before.generation,
      );
      const restored = await cache.read(scope, key);
      const uri = restored.file?.uri;
      if (!uri) return { written, decoded: false };
      const decoded = await new Promise((resolve) => {
        const img = new Image();
        const timer = setTimeout(() => resolve(false), 5_000);
        img.onload = () => {
          clearTimeout(timer);
          resolve(img.naturalWidth === 1);
        };
        img.onerror = () => {
          clearTimeout(timer);
          resolve(false);
        };
        img.src = uri;
        document.body.append(img);
      });
      // Revalidate the same bytes through actual IPC/SQLite while the cover is
      // painted. A new opaque filename here causes a second load and UI flash.
      const validatedAt = Date.now();
      const refreshed = await cache.commit(
        {
          ...restored.entry,
          validatedAt,
          accessedAt: validatedAt,
          retainUntil: validatedAt + 86_400_000,
        },
        image,
        restored.generation,
      );
      const validated = await cache.read(scope, key);
      return {
        written,
        uri,
        decoded,
        bytes: restored.file.bytes,
        refreshed,
        stableUri: validated.file?.uri === uri,
        renewed: validated.entry?.validatedAt >= restored.entry.validatedAt,
      };
    }, cacheScope);
    assert.equal(coverResult.written, "stored");
    assert.equal(
      coverResult.decoded,
      true,
      "Chromium should decode the private cover scheme",
    );
    assert.match(
      coverResult.uri,
      /^noquitlingo-cover:\/\/image\/[a-f0-9]+\.image$/,
    );
    assert(coverResult.bytes > 0);
    assert.equal(coverResult.refreshed, "stored");
    assert.equal(
      coverResult.stableUri,
      true,
      "unchanged validation must not replace a painted cover URI",
    );
    assert.equal(coverResult.renewed, true);
    await window.reload();
    const reopenedCover = await window.evaluate(async (scope) => {
      const cache = window.noQuitLingoDesktop.mediaCache;
      const key = "a".repeat(64);
      const restored = await cache.read(scope, key);
      await cache.invalidate(scope, key, "forbidden");
      const removed = await cache.read(scope, key);
      return { etag: restored.entry?.etag, removed: removed.entry === null };
    }, cacheScope);
    assert.deepEqual(reopenedCover, { etag: '"smoke-cover"', removed: true });

    const activityCaptureEnabled = await window.evaluate(async () =>
      window.noQuitLingoDesktop?.getActivityCaptureEnabled
        ? window.noQuitLingoDesktop.getActivityCaptureEnabled()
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
        await window.noQuitLingoDesktop?.createLocalMediaUrl?.(mediaPath);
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
      /^noquitlingo-media:\/\/local-audio\//,
    );
    assert.equal(localMediaResult.status, 206);
    assert.match(localMediaResult.contentRange || "", /^bytes 0-2\//);
    assert.equal(localMediaResult.body, "ID3");

    // In dev the Inspector is served by electron-vite, not the Web app.
    const [inspector] = await Promise.all([
      electronApp.waitForEvent("window", { timeout: 5_000 }),
      window.evaluate(() =>
        window.noQuitLingoDesktop.patchSettingsSnapshot({
          contextInspectorEnabled: true,
        }),
      ),
    ]);
    await inspector.waitForURL(`${rendererUrl}/context-inspector/index.html`, {
      timeout: 5_000,
    });
    assert.ok(
      await inspector.evaluate(async () =>
        Boolean((await window.noQuitLingoContextInspector.getState()).context),
      ),
      "The dev Inspector page must be authorized to read activity state",
    );
  } finally {
    if (electronApp) {
      await electronApp.close();
    }
    rmSync(userDataDir, { force: true, recursive: true });
  }
}

const server = await startFixtureServer(PORT);
const renderer = await startFixtureServer(0);

try {
  await runDesktopSmoke(`http://${HOST}:${renderer.address().port}`);
  process.stdout.write("Desktop smoke test passed.\n");
} finally {
  await new Promise((resolve) => renderer.close(resolve));
  await new Promise((resolve) => server.close(resolve));
}
