import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { stopOwnedProcess } from "../out/main/ownedProcess.js";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";
import { isolatedChildEnv } from "../src/main/isolatedChildEnv.mjs";

// This gate deliberately launches the packaged app: both the running backend
// and the short recovery worker must come from its frozen resources, not .venv.
const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const executable =
  process.env.NOQUITLINGO_RECOVERY_TEST_EXECUTABLE ||
  join(desktopRoot, "release/win-unpacked/NoQuitLingo.exe");
assert.ok(
  existsSync(executable),
  "Build an unpacked desktop with both sidecars first",
);
const directory = mkdtempSync(join(tmpdir(), "noquitlingo-packaged-recovery-"));
const archive = join(directory, "complete.noquitlingo-recovery");
const marker = join(directory, "native-events.json");
const sourceData = join(directory, "source");
const targetData = join(directory, "target");
const sidecarTemporary = join(directory, "sidecar-temp");
mkdirSync(sidecarTemporary);
const corruptCache = process.argv.includes("--damaged-cache");
const server = net.createServer().listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const dictionaryServer = net.createServer().listen(0, "127.0.0.1");
await once(dictionaryServer, "listening");
const dictionaryPort = dictionaryServer.address().port;
await new Promise((done) => dictionaryServer.close(done));
await new Promise((done) => server.close(done));
const origin = `http://127.0.0.1:${port}`;
const dictionaryOrigin = `http://127.0.0.1:${dictionaryPort}`;
let application;
let page;
let succeeded = false;
const environment = {};
for (const key of [
  "PATH",
  "Path",
  "SystemRoot",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOME",
  // Linux display/session discovery; do not inherit unrelated backend config.
  "DISPLAY",
  "XAUTHORITY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "LD_LIBRARY_PATH",
]) {
  if (process.env[key]) environment[key] = process.env[key];
}

function prepareProfile(root, name) {
  mkdirSync(join(root, "content"), { recursive: true });
  writeFileSync(
    join(root, "content", "retained-original.txt"),
    `${name}: original content`,
  );
  writeFileSync(
    join(root, "desktop-settings.json"),
    JSON.stringify({
      desktopRuntimeMode: "local-only",
      desktopContentDownloadDir: join(root, "content"),
      uiLocalePreference: "en-US",
      resolvedUiLocale: "en-US",
      recoveryGateMachineSetting: name,
    }),
  );
}

async function waitUntil(check, description, timeout = 60_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error(`Timed out: ${description}`);
}

async function stop() {
  if (!application) return;
  const current = application;
  application = undefined;
  const processRef = current.process();
  const closed = current.close();
  let timer;
  try {
    await Promise.race([
      closed,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("App cleanup timed out")),
          // Production allows 15 seconds to confirm owned-process shutdown;
          // cache handles and the automation connection close afterwards.
          30_000,
        );
      }),
    ]);
  } catch (error) {
    console.error("Recovery gate cleanup diagnostic", {
      name: error?.name,
      message: error?.message,
      exitCode: processRef.exitCode,
      signalCode: processRef.signalCode,
      stdoutEnded: processRef.stdout?.readableEnded,
      stdoutDestroyed: processRef.stdout?.destroyed,
      stderrEnded: processRef.stderr?.readableEnded,
      stderrDestroyed: processRef.stderr?.destroyed,
    });
    try {
      await stopOwnedProcess(processRef);
    } catch (cleanupError) {
      console.error(
        "Recovery gate forced cleanup failed",
        cleanupError?.message,
      );
    }
    throw error; // A forced cleanup is not a passing normal-exit acceptance.
  } finally {
    clearTimeout(timer);
  }
  assert.deepEqual(
    readdirSync(sidecarTemporary),
    [],
    "Stopped frozen sidecars must retire their owned temporary extraction files",
  );
  for (const serviceOrigin of [origin, dictionaryOrigin])
    await waitUntil(
      async () => {
        try {
          await fetch(`${serviceOrigin}/readyz`, {
            signal: AbortSignal.timeout(500),
          });
          return false;
        } catch {
          return true;
        }
      },
      "owned local service shutdown",
      20_000,
    );
}

async function start(userData) {
  application = await electron.launch({
    executablePath: executable,
    cwd: directory,
    timeout: 90_000,
    args: [
      ...getElectronTestSandboxArgs(),
      "--disable-gpu",
      `--user-data-dir=${userData}`,
    ],
    env: {
      ...environment,
      TEMP: sidecarTemporary,
      TMP: sidecarTemporary,
      TMPDIR: sidecarTemporary,
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: userData,
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: userData,
      NOQUITLINGO_DESKTOP_WEB_URL: `${origin}/settings`,
      NOQUITLINGO_DESKTOP_BACKEND_HOST: "127.0.0.1",
      NOQUITLINGO_DESKTOP_BACKEND_PORT: String(port),
      NOQUITLINGO_DESKTOP_BACKEND_HEALTH_URL: `${origin}/readyz`,
      NOQUITLINGO_DESKTOP_BACKEND_MODE: "sidecar",
      NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "sidecar",
      NOQUITLINGO_DESKTOP_DICTIONARY_HOST: "127.0.0.1",
      NOQUITLINGO_DESKTOP_DICTIONARY_PORT: String(dictionaryPort),
      NOQUITLINGO_DESKTOP_DICTIONARY_HEALTH_URL: `${dictionaryOrigin}/readyz`,
      NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
      NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "false",
      CACHE_BACKEND: "memory",
      PODCAST_AUTO_REFRESH_ENABLED: "false",
      CONTENT_OCR_PROVIDER: "disabled",
      USER_HOME: join(userData, "backend-home"),
    },
  });
  await application.evaluate(
    ({ app, dialog }, paths) => {
      const events = {
        relaunch: false,
        confirmations: [],
        errors: [],
        response: 0,
      };
      globalThis.recoveryGate = events;
      const persist = () =>
        process
          .getBuiltinModule("fs")
          .writeFileSync(paths.marker, JSON.stringify(events));
      // Native chooser/confirmation is the only boundary replaced by automation;
      // production IPC, validation, owner shutdown and packaged workers stay real.
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: paths.archive,
      });
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [paths.archive],
      });
      dialog.showMessageBox = async (...args) => {
        const options = args.at(-1);
        if (options.type === "warning") events.confirmations.push(options);
        else events.errors.push(options);
        persist();
        return {
          response:
            options.type === "warning"
              ? events.response
              : (options.cancelId ?? options.defaultId ?? 0),
        };
      };
      // Observe the real relaunch request, then let the test launch the next
      // instance explicitly so no untracked app is left running on failure.
      app.relaunch = () => {
        events.relaunch = true;
        persist();
      };
    },
    { archive, marker },
  );
  page = await application.firstWindow({ timeout: 90_000 });
  page.setDefaultTimeout(30_000);
  await page.waitForFunction(
    (expectedOrigin) =>
      location.origin === expectedOrigin &&
      Boolean(window.noQuitLingoDesktop?.getLocalProfile),
    origin,
    { timeout: 90_000 },
  );
  const info = await page.evaluate(() =>
    window.noQuitLingoDesktop.getRuntimeInfo(),
  );
  assert.equal(await application.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(info.backendMode, "sidecar");
  assert.equal(info.dictionaryMode, "sidecar");
  const profile = await page.evaluate(() =>
    window.noQuitLingoDesktop.getLocalProfile(),
  );
  assert.ok(profile?.localProfileId);
  return profile;
}

async function api(profile, path, body, method = "POST", expectedStatus = 200) {
  const response = await fetch(`${origin}${path}`, {
    method: body === undefined ? "GET" : method,
    headers: {
      "Content-Type": "application/json",
      "X-NoQuitLingo-Local-Profile-Id": profile.localProfileId,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json();
  assert.equal(
    response.status,
    expectedStatus,
    `${path}: ${JSON.stringify(result)}`,
  );
  return result;
}

async function uploadManagedBook(profile) {
  const input = join(directory, "managed-recovery.epub");
  const seeded = spawnSync(
    "uv",
    [
      "run",
      "--no-sync",
      "python",
      "-c",
      "from pathlib import Path; import sys; from scripts.seed_mobile_e2e_content import _write_epub; _write_epub(Path(sys.argv[1]), force=False)",
      input,
    ],
    {
      cwd: resolve(desktopRoot, "../.."),
      env: isolatedChildEnv(process.env),
      encoding: "utf8",
      windowsHide: true,
    },
  );
  assert.equal(seeded.status, 0, "Synthetic EPUB preparation failed");
  const form = new FormData();
  form.append(
    "file",
    new Blob([readFileSync(input)], { type: "application/epub+zip" }),
    "managed-recovery.epub",
  );
  const response = await fetch(`${origin}/api/content/uploads`, {
    method: "POST",
    headers: { "X-NoQuitLingo-Local-Profile-Id": profile.localProfileId },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.status, 202);
  let upload = await response.json();
  await waitUntil(async () => {
    upload = await api(profile, `/api/content/uploads/${upload.upload_id}`);
    assert.notEqual(upload.status, "failed", JSON.stringify(upload.error));
    return upload.status === "ready";
  }, "managed EPUB publication");
  const units = await api(
    profile,
    `/api/content/units/epub?item_id=${encodeURIComponent(upload.item_id)}&mode=reading`,
  );
  assert.equal(units.units.length, 1);
  return units.units[0].source_id;
}

try {
  prepareProfile(sourceData, "source");
  prepareProfile(targetData, "target");
  const source = await start(sourceData);
  const managedSourceId = await uploadManagedBook(source);
  const managedBundlePath = `/api/content/bundle?source_id=${encodeURIComponent(managedSourceId)}`;
  const managedBefore = await api(source, managedBundlePath);
  assert.ok(
    JSON.stringify(managedBefore).includes(
      "The seeded reader opens a real EPUB chapter.",
    ),
  );
  const imported = await api(source, "/api/content/plain-text/import", {
    title: "Recovery acceptance reading",
    text: "A quiet morning invites careful reading. Notes and identity must survive recovery.",
  });
  const note = await api(
    source,
    "/api/content/notes",
    {
      source_type: "plain_text",
      source_id: imported.unit.source_id,
      body: "Original private note — 恢复验收",
      anchor: { kind: "chapter" },
    },
    "POST",
    201,
  );
  const outbox = await api(source, "/api/desktop-local/mutations");
  assert.ok(outbox.items.some((item) => item.entity_type === "note"));
  // Exercise the real settings button, not an injected replacement page.
  await page
    .getByRole("button", { name: "Create recovery archive", exact: true })
    .click();
  await waitUntil(
    () => existsSync(archive),
    "packaged full archive publication",
  );
  await stop();

  if (corruptCache) {
    mkdirSync(join(targetData, "cache"), { recursive: true });
    writeFileSync(
      join(targetData, "cache/client-read.sqlite"),
      "damaged disposable cache",
    );
    writeFileSync(
      join(targetData, "cache/explicit-download.bin"),
      "retained explicit download",
    );
  }
  const target = await start(targetData);
  assert.notEqual(target.localProfileId, source.localProfileId);
  const cacheScopes = [
    JSON.stringify([origin, `local:${target.localProfileId}`]),
    JSON.stringify([origin, `local:${source.localProfileId}`]),
    JSON.stringify(["https://unrelated.example", "remote-account-retained"]),
  ];
  await page.evaluate(
    async ({ scopes, corruptCache }) => {
      const { clientCache, mediaCache } = window.noQuitLingoDesktop;
      const now = Date.now();
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pGQAAAAASUVORK5CYII=",
        ),
        (char) => char.charCodeAt(0),
      );
      for (const scope of scopes) {
        const entry = {
          scope,
          key: "recovery-gate",
          domain: "navigation",
          representation: "home-v1",
          schema: 1,
          payload: "{}",
          bytes: 2,
          validatedAt: now,
          accessedAt: now,
          retainUntil: now + 600_000,
        };
        if (!corruptCache) {
          const snapshot = await clientCache.read(scope, entry.key);
          if (
            (await clientCache.commit(entry, snapshot.generation)).status !==
            "stored"
          )
            throw new Error("Read-cache fixture was not stored");
        }
        const key = "b".repeat(64);
        const mediaSnapshot = await mediaCache.read(scope, key);
        if (
          (await mediaCache.commit(
            {
              scope,
              key,
              mime: "image/png",
              bytes: bytes.length,
              validatedAt: now,
              accessedAt: now,
              retainUntil: now + 600_000,
            },
            bytes,
            mediaSnapshot.generation,
          )) !== "stored"
        )
          throw new Error("Media fixture was not stored");
      }
    },
    { scopes: cacheScopes, corruptCache },
  );
  const targetNoteSource = await api(target, "/api/content/plain-text/import", {
    title: "Target safety copy",
    text: "This data belongs in the retained safety copy.",
  });
  const before = await api(target, "/api/desktop-local/mutations");
  const cancelled = await page.evaluate(() =>
    window.noQuitLingoDesktop.restoreLocalRecoveryArchive(),
  );
  assert.deepEqual(cancelled, { status: "cancelled" });
  assert.deepEqual(await api(target, "/api/desktop-local/mutations"), before);
  assert.equal(
    (await page.evaluate(() => window.noQuitLingoDesktop.getLocalProfile()))
      .localProfileId,
    target.localProfileId,
  );
  let events = JSON.parse(readFileSync(marker, "utf8"));
  assert.equal(events.confirmations[0].defaultId, 0);
  assert.equal(events.confirmations[0].cancelId, 0);
  assert.equal(events.errors.length, 0);
  await application.evaluate(() => {
    globalThis.recoveryGate.response = 1;
  });
  const closed = application.waitForEvent("close", { timeout: 90_000 });
  // The window is intentionally destroyed before installation; do not await an
  // IPC response from that destroyed renderer as a completion signal.
  await page.evaluate(() => {
    void window.noQuitLingoDesktop.restoreLocalRecoveryArchive();
  });
  await closed;
  application = undefined;
  events = JSON.parse(readFileSync(marker, "utf8"));
  assert.deepEqual(
    events.errors,
    [],
    "Installation must not use the error/quit path",
  );
  assert.equal(events.relaunch, true);
  assert.ok(existsSync(join(targetData, "local/recovery-install-intent.json")));

  const restored = await start(targetData);
  const retainedCaches = await page.evaluate(
    async (scopes) =>
      Promise.all(
        scopes.map(async (scope) => ({
          read: Boolean(
            (
              await window.noQuitLingoDesktop.clientCache.read(
                scope,
                "recovery-gate",
              )
            ).entry,
          ),
          media: Boolean(
            (
              await window.noQuitLingoDesktop.mediaCache.read(
                scope,
                "b".repeat(64),
              )
            ).entry,
          ),
        })),
      ),
    cacheScopes,
  );
  assert.deepEqual(retainedCaches, [
    { read: false, media: false },
    { read: false, media: false },
    { read: !corruptCache, media: !corruptCache },
  ]);
  if (corruptCache) {
    const quarantine = readdirSync(join(targetData, "cache")).find((name) =>
      name.startsWith("recovery-quarantine-"),
    );
    assert.ok(quarantine);
    assert.equal(
      readFileSync(
        join(targetData, "cache", quarantine, "client-read.sqlite"),
        "utf8",
      ),
      "damaged disposable cache",
    );
    assert.equal(
      readFileSync(join(targetData, "cache/explicit-download.bin"), "utf8"),
      "retained explicit download",
    );
  }
  assert.deepEqual(
    restored,
    source,
    "Restoration preserves both profile and device identity",
  );
  assert.equal(
    existsSync(join(targetData, "local/recovery-install-intent.json")),
    false,
  );
  const managedAfter = await api(restored, managedBundlePath);
  assert.deepEqual(managedAfter.blocks, managedBefore.blocks);
  assert.equal(managedAfter.id, managedBefore.id);
  const restoredNote = await api(restored, `/api/content/notes/${note.id}`);
  assert.equal(restoredNote.body, note.body);
  assert.equal(restoredNote.version, note.version);
  assert.deepEqual(
    (await api(restored, "/api/desktop-local/mutations")).items,
    outbox.items,
  );
  const denied = await fetch(`${origin}/api/content/notes/${note.id}`, {
    headers: { "X-NoQuitLingo-Local-Profile-Id": target.localProfileId },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(denied.status, 401);
  const settings = JSON.parse(
    readFileSync(join(targetData, "desktop-settings.json"), "utf8"),
  );
  assert.equal(settings.recoveryGateMachineSetting, "target");
  assert.equal(
    readFileSync(
      join(settings.desktopContentDownloadDir, "retained-original.txt"),
      "utf8",
    ),
    "source: original content",
  );
  assert.equal(
    readFileSync(join(targetData, "content/retained-original.txt"), "utf8"),
    "target: original content",
  );
  const banks = readdirSync(join(targetData, "local/recovery-history"));
  assert.equal(banks.length, 1);
  assert.ok(
    existsSync(
      join(targetData, "local/recovery-history", banks[0], "originals"),
    ),
  );
  assert.ok(targetNoteSource.unit.source_id);
  await page.goto(
    `${origin}/sentence-study?source_id=${encodeURIComponent(imported.unit.source_id)}`,
  );
  await page
    .getByText("A quiet morning invites careful reading.", { exact: true })
    .first()
    .waitFor({ state: "visible" });
  await page.goto(
    `${origin}/reading?source_id=${encodeURIComponent(managedSourceId)}`,
  );
  await page
    .getByText("The seeded reader opens a real EPUB chapter.", { exact: false })
    .first()
    .waitFor({ state: "visible" });
  await stop();
  console.log(
    "Packaged recovery: real settings backup, native cancel/confirm, frozen worker, owner shutdown, cross-profile restart, managed EPUB, notes/outbox/content and safety copy passed.",
  );
  succeeded = true;
} catch (error) {
  console.error(error);
  console.error(`Isolated recovery diagnostics retained at ${directory}`);
  if (page && !page.isClosed())
    console.error(
      (
        await page
          .locator("body")
          .innerText({ timeout: 1_000 })
          .catch(() => "Page unavailable during cleanup")
      ).slice(0, 3000),
    );
  throw error;
} finally {
  await stop();
  if (succeeded) {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
    assert.ok(directory.includes("noquitlingo-packaged-recovery-"));
    rmSync(directory, { recursive: true, force: true });
  }
}
