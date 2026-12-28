// Opt-in, offline gate for the built shell and staged dev worker. No downloads.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { _electron as electron } from "playwright";
import {
  getElectronTestSandboxArgs,
  inspectElectronRuntime,
} from "./electron-runtime-lib.mjs";

const {
  values: { model: modelPath, gpu, auto },
} = parseArgs({
  options: {
    model: { type: "string" },
    gpu: { type: "boolean" },
    auto: { type: "boolean" },
  },
});
if (modelPath !== undefined) {
  assert(
    isAbsolute(modelPath) &&
      !/^[\\/]{2}/.test(modelPath) &&
      /\.gguf$/i.test(modelPath) &&
      statSync(modelPath).isFile(),
    "--model must be an absolute local GGUF file path",
  );
}
assert(!(gpu && auto), "Choose --gpu or --auto");
assert(!(gpu || auto) || modelPath, "Hardware selection requires --model");
const episodeId = 42;
const mainEntry = join(import.meta.dirname, "../out/main/index.js");
assert(existsSync(mainEntry), "Build Desktop before running this gate");
const executablePath = realpathSync(
  process.env.ELECTRON_EXEC_PATH || inspectElectronRuntime().executablePath,
);
// The recovery fixture must never start a real bundled service.
const resources = join(
  dirname(executablePath),
  process.platform === "darwin" ? "../Resources" : "resources",
);
assert(
  existsSync(join(resources, "default_app.asar")) &&
    ["app", "app.asar", "backend"].every(
      (entry) => !existsSync(join(resources, entry)),
    ),
  "Use stock development Electron without a bundled backend",
);

function seedEpisode(scope) {
  const model = /nano/i.test(basename(modelPath)) ? "nano" : "full";
  const models = join(profile, "podcast-models");
  mkdirSync(models, { recursive: true });
  copyFileSync(modelPath, join(models, `${model}.gguf`));
  const path = join(profile, "episode.mp3");
  copyFileSync(
    join(
      import.meta.dirname,
      "../../web/src/features/desktop-onboarding/artwork/rainy-morning.mp3",
    ),
    path,
  );
  // Avoid sub-millisecond rounding across Windows FILETIME conversions.
  const timestamp = Math.floor(Date.now() / 1000);
  utimesSync(path, timestamp, timestamp);
  const { size, mtimeMs } = statSync(path);
  const row = {
    path,
    size,
    mtimeMs: Math.floor(mtimeMs),
    updatedAt: new Date().toISOString(),
    ownsFile: true,
    sourceTitle: "A Rainy Morning",
  };
  const index = join(appData, "noquitlingo");
  mkdirSync(index, { recursive: true });
  const digest = createHash("sha256").update(scope).digest("hex");
  writeFileSync(
    join(index, `desktop_exported_audio_map_v2_${digest}.json`),
    JSON.stringify({ version: 2, scope, records: { [episodeId]: row } }),
  );
  return model;
}

async function checkInference(page, scope, model, device) {
  assert(device, "--gpu requested but no accelerator was detected");
  const { actual, ready, transcript } = await page.evaluate(
    async (job) => {
      const api = window.noQuitLingoDesktop.podcastTranscription;
      const requestId = crypto.randomUUID();
      let actual;
      const unsubscribe = api.subscribe((event) => {
        if (event.requestId === requestId && event.device)
          actual = event.device;
      });
      try {
        await api.start({ ...job, requestId });
        return {
          actual,
          ready: await api.ready(job.scope, [job.episodeId]),
          transcript: await api.read(job.scope, job.episodeId),
        };
      } finally {
        unsubscribe();
      }
    },
    { scope, episodeId, model, hardware: device.id },
  );
  if (device.id === "auto") assert(actual);
  else assert.equal(actual, device.name);
  assert.deepEqual(ready, [episodeId]);
  assert(transcript, "Missing saved transcript");
  assert.match(transcript.text, /waited for the rain/i);
  const street = transcript.segments.find((s) =>
    /street was almost empty/i.test(s.text),
  );
  assert(
    street?.start_time >= 6 && street.start_time < 10,
    "Expected street sentence near 7s",
  );
  const words = transcript.segments.flatMap((s) => s.timed_spans);
  assert(words.length >= 60, "Expected timed speech throughout the narration");
  assert(
    words.every(
      (word, i) =>
        word.start_ms >= (words[i - 1]?.end_ms ?? 0) &&
        word.end_ms > word.start_ms &&
        word.end_ms <= transcript.durationMs,
    ),
  );
  console.log(`${model} on ${actual}: ${words.length} timed words`);
}

const unexpected = [];
const server = createServer(({ method, url }, res) => {
  if (method === "GET" && url === "/") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end('<!doctype html><main id="ready">Podcast fixture</main>');
  }
  if (
    method === "GET" &&
    ["/favicon.ico", "/noquitlingo-icon-bubble.svg"].includes(url)
  )
    return res.writeHead(204).end();
  unexpected.push(`${method} ${url}`);
  res.writeHead(404).end();
});
const profile = realpathSync(mkdtempSync(join(tmpdir(), "podcast-dev-")));
const appData = join(profile, "data");
let app;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const renderer = `http://127.0.0.1:${server.address().port}`;
  // Do not inherit credentials, sidecar commands, auto-launch or profile overrides.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|SYSTEMDRIVE|PROGRAMFILES|PROGRAMDATA|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|LC_ALL|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS)$/i.test(
        key,
      ),
    ),
  );
  app = await electron.launch({
    executablePath,
    cwd: profile,
    chromiumSandbox: true,
    args: [
      ...getElectronTestSandboxArgs(),
      `--user-data-dir=${profile}`,
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--use-mock-keychain",
      "--password-store=basic",
      mainEntry,
    ],
    env: {
      ...env,
      HOME: profile,
      TEMP: profile,
      TMP: profile,
      USERPROFILE: profile,
      APPDATA: profile,
      LOCALAPPDATA: profile,
      NOQUITLINGO_DESKTOP_WEB_URL: renderer,
      NOQUITLINGO_DESKTOP_BACKEND_MODE: "sidecar",
      NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
      NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
      NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: appData,
    },
  });
  const page = await app.firstWindow();
  await page.waitForURL(/^file:.*\/renderer\/index\.html(?:\?|$)/);
  await page.locator("#retry").waitFor();
  assert(
    await page.evaluate(() => !window.noQuitLingoDesktop.podcastTranscription),
  );
  const paths = await app.evaluate(({ app }) => {
    process.env.NOQUITLINGO_DESKTOP_BACKEND_MODE = "off";
    return [app.getPath("userData"), app.getPath("appData")];
  });
  assert.deepEqual(paths, [profile, appData]);
  await page.evaluate(() => window.noQuitLingoDesktop.retryLoad());
  await page.waitForURL(`${renderer}/`);
  await page.locator("#ready").waitFor();
  await app.context().setOffline(true);
  const runtime = await page.evaluate(() => {
    const shell = window.noQuitLingoDesktop;
    if (shell.connectedOnly !== false)
      throw new Error("Expected development shell");
    if (!shell.podcastTranscription)
      throw new Error(
        "Missing podcast bridge after Retry; stage the dev worker first",
      );
    return shell.getRuntimeInfo();
  });
  assert.equal(runtime.appUrl, renderer);
  assert.equal(runtime.backendMode, "off");
  assert.equal(runtime.dictionaryMode, "off");

  const owner = (base) => JSON.stringify([base, "podcast-dev-account"]);
  const scope = owner(renderer);
  const model = modelPath && seedEpisode(scope);
  const setOwner = (scope) =>
    page.evaluate(async (scope) => {
      const shell = window.noQuitLingoDesktop;
      await shell.localData.admit(scope);
      await shell.podcastTranscription.setOwner(scope);
    }, scope);
  const ready = (scope) =>
    page.evaluate(
      ([scope, id]) =>
        window.noQuitLingoDesktop.podcastTranscription.ready(scope, [id]),
      [scope, episodeId],
    );
  await setOwner(scope);
  assert.deepEqual(await ready(scope), []);
  const models = await page.evaluate(() =>
    window.noQuitLingoDesktop.podcastTranscription.models(),
  );
  const expected = ["nano", "full"];
  if (process.platform === "win32")
    expected.push(
      "faster-whisper-large-v3",
      "fun-asr-nano-2512",
      "qwen3-asr-1.7b",
    );
  assert.deepEqual(models.map((m) => m.id).sort(), expected.sort());
  assert.deepEqual(
    models.filter((m) => m.installed).map((m) => m.id),
    model ? [model] : [],
    "Check the pinned model's filename and digest",
  );
  const devices = await page.evaluate(() =>
    window.noQuitLingoDesktop.podcastTranscription.devices(),
  );
  assert(Array.isArray(devices) && devices.every((d) => d.id && d.name)); // [] on CPU-only hosts
  if (model) {
    const device = gpu
      ? devices.find((d) => d.id !== "cpu" && d.id !== "auto")
      : auto
        ? { id: "auto" }
        : { id: "cpu", name: "CPU" };
    await checkInference(page, scope, model, device);
  }

  // A valid remote scope alone is not a binding. No backend traffic is needed.
  const remoteBase = "https://podcast.invalid";
  const remote = owner(remoteBase);
  const prefixed = owner(`${renderer}/learn`);
  await assert.rejects(setOwner(remote), /podcast_device_unavailable/);
  await setOwner(prefixed);
  assert.deepEqual(await ready(prefixed), []);
  await page.evaluate(
    (base) => window.noQuitLingoDesktop.bindBackend("active", base),
    remoteBase,
  );
  await assert.rejects(ready(prefixed), /podcast_device_unavailable/);
  await setOwner(remote);
  assert.deepEqual(await ready(remote), []);
  assert.deepEqual(unexpected, []);
  console.log(
    `Desktop dev podcast transcription passed: ${models.length} models, ${devices.length} accelerators.`,
  );
} catch (error) {
  const log = join(profile, "logs", "desktop-main.log");
  if (existsSync(log))
    console.error("--- desktop-main.log ---\n" + readFileSync(log, "utf8"));
  throw error;
} finally {
  try {
    await app?.close();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
