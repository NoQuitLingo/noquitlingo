// Drive the real packaged renderer with disposable profiles and a loopback API.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { packagedExecutable } from "./test-helpers/packaged-executable.mjs";

const windows = process.platform === "win32";
const executable = packagedExecutable();
const official = process.argv.includes("--official");
const area = mkdtempSync(join(tmpdir(), "noquitlingo-connected-"));
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|WINDIR|COMSPEC|PATHEXT|PATH|SYSTEMDRIVE|PROGRAMFILES|PROCESSOR_ARCHITECTURE|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|LD_LIBRARY_PATH)$/i.test(
      key,
    ),
  ),
);

async function withClient(
  check,
  profile = mkdtempSync(join(area, "profile-")),
  settings = {},
) {
  writeFileSync(
    join(profile, "desktop-settings.json"),
    JSON.stringify({ uiLocalePreference: "en-US", ...settings }),
  );
  // Verify official updater admission without contacting the release catalog.
  writeFileSync(
    join(profile, "desktop-updates.json"),
    JSON.stringify({ automatic: false }),
  );
  const application = await electron.launch({
    executablePath: executable,
    timeout: 90_000,
    cwd: profile,
    chromiumSandbox: true,
    args: [
      `--user-data-dir=${profile}`,
      "--disable-gpu",
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
    env: {
      ...env,
      ...(!windows && {
        HOME: profile,
        TMPDIR: profile,
        USER_HOME: join(profile, "backend-home"),
        CACHE_BACKEND: "memory",
        PODCAST_AUTO_REFRESH_ENABLED: "false",
        CONTENT_OCR_PROVIDER: "disabled",
      }),
      TEMP: profile,
      TMP: profile,
      APPDATA: profile,
      LOCALAPPDATA: profile,
      USERPROFILE: profile,
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
    },
  });
  try {
    const page = await application.firstWindow({ timeout: 90_000 });
    assert(await application.evaluate(({ app }) => app.isPackaged));
    page.setDefaultTimeout(30_000);
    await check(page, application, profile);
  } catch (error) {
    const log = join(profile, "logs/desktop-main.log");
    if (existsSync(log)) console.error(readFileSync(log, "utf8").slice(-3000));
    throw error;
  } finally {
    await application.close();
  }
}

const runtime = (page) =>
  page.evaluate(() => window.noQuitLingoDesktop.getRuntimeInfo());
const cloud = (page) =>
  page.getByRole("button", { name: /Use NoQuitLingo Cloud/ });
async function checkUpdater(page) {
  const state = await page.evaluate(() =>
    window.noQuitLingoDesktop.updates?.getState(),
  );
  assert.equal(Boolean(state), official && windows);
  if (state) assert.equal(state.automatic, false);
  assert.equal(
    await page.evaluate(
      () => typeof window.noQuitLingoDesktop.checkDesktopRelease === "function",
    ),
    official && !windows,
  );
}

const requests = [];
const audio = Buffer.from("isolated-download-fixture");
const api = createServer((request, response) => {
  requests.push(request.url);
  response.setHeader("Content-Type", "application/json");
  if (request.url === "/api/auth/registration-status") {
    response.end(JSON.stringify({ registration_allowed: false }));
  } else if (request.url?.startsWith("/api/auth/social/providers")) {
    response.end(JSON.stringify({ providers: [] }));
  } else if (request.url === "/api/podcast/episode/42/download") {
    response
      .writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Length": audio.length,
      })
      .end(audio);
  } else response.writeHead(404).end();
});

async function checkDictionary(page, application) {
  const folder = mkdtempSync(join(area, "dictionary-"));
  execFileSync(
    join(
      import.meta.dirname,
      "../../../packages/native/mdict-reader/target/release",
      windows ? "mdict-fixture.exe" : "mdict-fixture",
    ),
    [folder],
  );
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, folder);
  const request = async (input) => {
    const result = await page.evaluate(
      (command) => window.noQuitLingoDesktop.localDictionaries.request(command),
      input,
    );
    assert.equal(result.status, "ok", result.code);
    return result.data;
  };
  const linked = await request({ operation: "link", requestId: "link" });
  const { installationId } = linked.sources[0];
  await request({ operation: "enabled", installationId, enabled: true });
  const lookup = await request({
    operation: "lookup",
    installationId,
    query: "apple",
    offset: 0,
    requestId: "lookup",
  });
  assert.equal(lookup.status, "found");
}

let appUrl;
let unexpectedRequests = 0;
const other = createServer((request, response) => {
  // A different service can answer readiness, but must never serve the UI.
  if (!windows && request.url === "/readyz") return response.end("{}");
  unexpectedRequests++;
  response.writeHead(503).end();
});
try {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const backend = `http://127.0.0.1:${api.address().port}`;
  await withClient(async (page, application, profile) => {
    await cloud(page).waitFor();
    assert(await cloud(page).isEnabled());
    const info = await runtime(page);
    appUrl = new URL(info.appUrl);
    assert.equal(appUrl.origin, new URL(page.url()).origin);
    assert.equal(appUrl.hostname, "127.0.0.1");
    assert.equal(info.backendMode, windows ? "off" : "sidecar");
    assert.equal(info.dictionaryMode, windows ? "off" : "sidecar");
    assert.equal(info.dictionaryIsLocal, !windows);
    assert.equal(info.localContentBaseUrl, windows ? undefined : appUrl.origin);
    assert.equal(
      await page.evaluate(() => window.noQuitLingoDesktop.connectedOnly),
      windows,
    );
    await checkUpdater(page);
    if (windows)
      assert.equal(
        (
          await fetch(`${info.appUrl}/api/auth/registration-status`, {
            headers: { accept: "text/html" },
          })
        ).status,
        404,
      );
    await page.getByRole("textbox", { name: "Server address" }).fill(backend);
    await page.getByRole("button", { name: "Connect to my server" }).click();
    await page.waitForURL("**/login**");
    assert(requests.includes("/api/auth/registration-status"));
    assert.equal((await runtime(page)).backendBaseUrl, backend);

    // A pending sign-in must not redirect a download away from the active server.
    const download = await page.evaluate(
      async ({ directoryPath, url }) => {
        const client = window.noQuitLingoDesktop;
        await client.bindBackend("sign-in", "https://example.invalid");
        return client.downloadPodcastEpisodeToPath({
          transferId: "fixture",
          url,
          directoryPath,
          fileName: "episode.mp3",
        });
      },
      {
        directoryPath: join(profile, "downloads"),
        url: `${backend}/api/podcast/episode/42/download`,
      },
    );
    assert.equal(download.ok, true);
    const scope = JSON.stringify([backend, "fixture"]);
    await page.evaluate(async (scope) => {
      const cache = window.noQuitLingoDesktop.clientCache;
      const { generation } = await cache.read(scope, "fixture");
      const now = Date.now();
      await cache.commit(
        {
          scope,
          key: "fixture",
          domain: "navigation",
          schema: 1,
          representation: "fixture",
          payload: "[]",
          bytes: 2,
          validatedAt: now,
          retainUntil: now + 60_000,
        },
        generation,
      );
    }, scope);
    await new Promise((resolve) => api.close(resolve));
    await page.reload();
    await page.waitForFunction(
      async (origin) =>
        (await window.noQuitLingoDesktop.getRuntimeInfo()).backendBaseUrl ===
        origin,
      backend,
    );
    assert.equal((await runtime(page)).desktopRuntimeMode, "self-hosted");
    const cached = await page.evaluate(
      (scope) => window.noQuitLingoDesktop.clientCache.read(scope, "fixture"),
      scope,
    );
    assert.equal(cached.entry?.payload, "[]");
    const file = await page.evaluate(
      (path) => window.noQuitLingoDesktop.readBinaryFile(path),
      download.savedPath,
    );
    assert.equal(file?.dataBase64, audio.toString("base64"));
    await checkDictionary(page, application);
  });

  // This opt-in gate consumes previously verified test weights. Never fetch a
  // multi-gigabyte asset implicitly during ordinary Windows acceptance.
  const models = process.argv.find((arg) =>
    arg.startsWith("--podcast-models="),
  );
  if (models) {
    assert(windows, "Use the Windows package for --podcast-models");
    const { verifyOfflineTranscription } =
      await import("./windows-podcast-transcription.mjs");
    await verifyOfflineTranscription(
      withClient,
      area,
      models.slice("--podcast-models=".length),
    );
  }

  // The previous instance must release its port. Never trust another listener.
  other.listen(Number(appUrl.port), appUrl.hostname);
  await once(other, "listening");
  await withClient(async (page) => {
    await page.locator("#retry").waitFor();
    assert.equal(new URL(page.url()).protocol, "file:");
    assert.equal(unexpectedRequests, 0);
    await new Promise((resolve) => other.close(resolve));
    await page.locator("#retry").click();
    await cloud(page).click({ timeout: 90_000 });
    await page.waitForURL("**/login**");
    const info = await runtime(page);
    assert.equal(info.desktopRuntimeMode, "cloud");
    assert.equal(info.backendBaseUrl, "https://api.noquitlingo.net");
    await checkUpdater(page);
  });
  console.log(
    `Packaged ${process.platform} client: Cloud, custom server, offline download/cache, linked lookup, port conflict and retry passed. Official updates:`,
    official,
  );
} finally {
  other.close();
  api.close();
  rmSync(area, { recursive: true, force: true, maxRetries: 5 });
}
