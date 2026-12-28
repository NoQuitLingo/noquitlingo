import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as files from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";
import { isolatedChildEnv } from "../src/main/isolatedChildEnv.mjs";

const childDependencies = { "./isolatedChildEnv.mjs": { isolatedChildEnv } };
const { buildManagedBackendContentEnv } = loadDesktopTs(
  "main/managedBackendEnv.ts",
  {
    "./outboundNetworkPolicy": {},
    "./managedAsrEnv": loadDesktopTs(
      "main/managedAsrEnv.ts",
      childDependencies,
      { URL },
    ),
  },
);

test("Linux login startup updates and removes only its own XDG entry", (t) => {
  const { setLinuxAutoLaunch } = loadDesktopTs(
    "main/linuxAutoLaunch.ts",
    { "node:fs": fs, "node:path": path },
    { process },
  );
  const home = fs.mkdtempSync(path.join(tmpdir(), "nql-autostart-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, "autostart");
  const entry = path.join(dir, "noquitlingo-autostart.desktop");
  setLinuxAutoLaunch(home, "/opt/No Quit/100%/noquitlingo", true);
  assert.match(
    fs.readFileSync(entry, "utf8"),
    /^Exec=\/usr\/bin\/env "\/opt\/No Quit\/100%%\/noquitlingo"$/m,
  );
  fs.writeFileSync(path.join(dir, "other.desktop"), "");
  setLinuxAutoLaunch(home, "/opt/NoQuitLingo/noquitlingo", true);
  assert.match(
    fs.readFileSync(entry, "utf8"),
    /^Exec=\/usr\/bin\/env "\/opt\/NoQuitLingo\/noquitlingo"$/m,
  );
  setLinuxAutoLaunch(home, "", false);
  assert.deepEqual(fs.readdirSync(dir), ["other.desktop"]);
});

test("startup tray permits quitting without starting a second window or runtime", () => {
  const { buildTrayMenuTemplate } = loadDesktopTs("main/trayMenu.ts");
  let quit = false;
  const menu = buildTrayMenuTemplate({
    starting: true,
    translate: (key) => key,
    quitApp: () => {
      quit = true;
    },
    showMainWindow: assert.fail,
    openTaskCenter: assert.fail,
    retryLoad: assert.fail,
  });
  assert.equal(menu.length, 1);
  menu[0].click();
  assert(quit);
});

for (const [service, factory] of [
  ["managedBackend", "createManagedBackendController"],
  ["managedDictionaryService", "createManagedDictionaryServiceController"],
]) {
  test(`${service} rejects a different listener and verifies the new child on retry`, async () => {
    let label;
    let responder;
    let binaryPresent = true;
    const env = {};
    const owned = loadDesktopTs("main/ownedProcess.ts", {
      ...childDependencies,
      "node:child_process": {
        spawn(command, _args, options) {
          label = options.env.NOQUITLINGO_DESKTOP_SIDECAR_ID;
          if (label) {
            assert.equal(options.shell, false);
            assert.equal(
              path.dirname(command),
              path.join("fixture with spaces", "backend"),
            );
          } else {
            assert.equal(options.shell, true);
          }
          return Object.assign(new EventEmitter(), {
            exitCode: null,
            signalCode: null,
          });
        },
      },
      "node:crypto": crypto,
      "node:fs": fs,
      "node:fs/promises": files,
      "node:os": { tmpdir },
      "node:path": path,
    });
    const controller = loadDesktopTs(
      `main/${service}.ts`,
      {
        "node:child_process": {},
        "node:fs": {
          existsSync: (file) =>
            binaryPresent || file.endsWith("start-backend.sh"),
        },
        "node:path": path,
        "./i18n": { translateDesktopMessage: (key) => key },
        "./ownedProcess": {
          ...owned,
          async stopOwnedProcess(child) {
            child.emit("close");
            await owned.waitForOwnedProcessCleanup(child);
          },
        },
      },
      {
        process: {
          env,
          platform: "darwin",
          resourcesPath: "fixture with spaces",
        },
        AbortSignal,
        fetch: async () =>
          new Response(null, {
            headers: responder ? { "X-NoQuitLingo-Sidecar": responder() } : {},
          }),
      },
    )[factory]({
      isPackaged: true,
      logDesktop: () => {},
      getManagedBackendEnv: () => ({}),
      getManagedDictionaryEnv: () => ({}),
    });

    try {
      assert.ok(await controller.startIfNeeded());
      assert.equal(controller.isReady(), false);
      const stale = label;
      responder = () => stale;
      assert.ok(await controller.startIfNeeded());
      assert.equal(controller.isReady(), false);
      responder = () => label;
      assert.equal(await controller.startIfNeeded(), undefined);
      assert.equal(controller.isReady(), true);
    } finally {
      await controller.stop();
    }
    assert.equal(controller.isReady(), false);

    if (service === "managedBackend") {
      binaryPresent = false;
      assert.equal(
        (await controller.startIfNeeded()).code,
        "backend_launcher_missing",
      );
      assert.equal(controller.isReady(), false);
    }

    // An explicit custom launcher still owns its own readiness protocol.
    env.NOQUITLINGO_DESKTOP_BACKEND_SIDECAR_CMD = "custom";
    env.NOQUITLINGO_DESKTOP_DICTIONARY_SIDECAR_CMD = "custom";
    responder = undefined;
    try {
      assert.equal(await controller.startIfNeeded(), undefined);
      assert.equal(controller.isReady(), true);
    } finally {
      await controller.stop();
    }
  });
}

test("Local-Only uses only the selected text AI endpoint without forwarding its key elsewhere", () => {
  const env = {
    LLM_PRIMARY_PROVIDER: "minimax",
    LLM_PRIMARY_BASE_URL: "https://primary.invalid/v1",
    LLM_PRIMARY_API_KEY: "primary-key",
    LLM_PRIMARY_MODEL: "model-a",
    LLM_FALLBACK_API_KEY: "backup-key",
    LLM_FALLBACK_BASE_URL: "https://backup.invalid/v1",
    LLM_FALLBACK_MODEL: "model-b",
  };
  const launch = (ai) =>
    buildManagedBackendContentEnv(env, "", "", {
      desktopRuntimeMode: "local-only",
      localDatabasePath: "/data/local.db",
      providerSettings: { ai },
    });

  const selected = launch({
    mode: "remote",
    endpointUrl: "https://primary.invalid/v1/",
  });
  assert.equal(selected.LLM_PRIMARY_API_KEY, "primary-key");
  assert.equal(selected.LLM_FALLBACK_API_KEY, "");
  assert.equal(selected.LLM_FALLBACK_MODEL, "");
  assert.equal(
    launch({ mode: "remote", provider: "minimax" }).LLM_PRIMARY_MODEL,
    "model-a",
  );
  for (const ai of [
    { mode: "disabled", provider: "minimax" },
    { mode: "local", provider: "minimax" },
    {
      mode: "remote",
      provider: "minimax",
      endpointUrl: "https://other.invalid/v1",
    },
  ]) {
    const blocked = launch(ai);
    assert.equal(blocked.LLM_PRIMARY_API_KEY, "");
    assert.equal(blocked.LLM_PRIMARY_BASE_URL, "");
    assert.equal(blocked.LLM_PRIMARY_MODEL, "");
  }
});

const workspace = "fixture.cn-beijing.maas.aliyuncs.com";
const speech = Object.freeze({
  ASR_MAIN_PROVIDER: "aliyun",
  ASR_MAIN_WORKSPACE_HOST: workspace,
  ASR_MAIN_API_KEY: "synthetic-main",
  ASR_MAIN_FEATURES:
    "live_cc,dictation,podcast_alignment,clip,podcast_transcription",
  ASR_MAIN_FILE_HOST: "dashscope.aliyuncs.com",
  ASR_MAIN_CLIP_MODEL: "qwen3-asr-flash",
  ASR_MAIN_REALTIME_MODEL: "fun-asr-realtime",
  ASR_UNUSED_API_KEY: "synthetic-unused",
  TRANSCRIPTION_SERVICE_API_KEYS: "synthetic-inbound",
  asr_hidden_endpoint: "https://other.invalid",
  REALTIME_CAPTION_MAX_SECONDS: "45",
  NOQUITLINGO_ASR_PROCESS_ONLY: "0",
});

function localBackend(env, providerSettings) {
  return buildManagedBackendContentEnv(env, "", "", {
    desktopRuntimeMode: "local-only",
    localDatabasePath: "/data/local.db",
    providerSettings,
  });
}

function profiles(env) {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => /^ASR_/i.test(name)),
  );
}

test("disabled Desktop domains and auxiliary processes inherit no speech profiles", () => {
  const { buildManagedDictionaryEnv } = loadDesktopTs(
    "main/managedDictionaryEnv.ts",
    childDependencies,
  );
  for (const child of [
    buildManagedDictionaryEnv(speech),
    buildManagedBackendContentEnv(speech, ""),
    localBackend(speech, {}),
    localBackend(speech, {
      realtime_caption: { mode: "local", provider: "aliyun" },
    }),
    localBackend(speech, {
      realtime_caption: { mode: "disabled", provider: "aliyun" },
    }),
  ]) {
    assert.deepEqual(profiles(child), {});
    assert.equal(child.NOQUITLINGO_ASR_PROCESS_ONLY, "1");
    assert.equal(child.TRANSCRIPTION_SERVICE_API_KEYS, "[]");
    assert.equal(child.REALTIME_CAPTION_MAX_SECONDS, "45");
  }
});

test("one launch profile exposes only the selected Local-Only features and destinations", () => {
  const captions = localBackend(speech, {
    realtime_caption: { mode: "remote", provider: "aliyun" },
  });
  assert.deepEqual(profiles(captions), {
    ASR_MAIN_PROVIDER: "aliyun",
    ASR_MAIN_WORKSPACE_HOST: workspace,
    ASR_MAIN_API_KEY: "synthetic-main",
    ASR_MAIN_FEATURES: "live_cc,dictation,podcast_alignment",
    ASR_MAIN_REALTIME_MODEL: "fun-asr-realtime",
  });
  assert.equal(captions.TRANSCRIPTION_LOCAL_ENGINE, "disabled");

  const file = localBackend(speech, {
    transcription: {
      mode: "remote",
      provider: "aliyun",
      endpointUrl:
        "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription",
    },
  });
  assert.equal(file.ASR_MAIN_FEATURES, "podcast_transcription");
  assert.equal(file.ASR_MAIN_FILE_HOST, "dashscope.aliyuncs.com");
  assert.equal(file.ASR_MAIN_CLIP_MODEL, undefined);
  assert.equal(file.ASR_MAIN_REALTIME_MODEL, undefined);
});

test("connected server profiles are independent of saved Local-Only choices", () => {
  const env = buildManagedBackendContentEnv(
    {
      ...speech,
      ASR_MAIN_FEATURES:
        "live_cc,dictation,podcast_alignment,podcast_transcription",
      ASR_SHORT2_PROVIDER: "deepgram",
      ASR_SHORT2_FEATURES: "clip",
      ASR_SHORT2_API_KEY: "synthetic-short",
      TRANSCRIPTION_LOCAL_ENGINE: "sensevoice",
      PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR: "server",
    },
    "",
    "",
    {
      desktopRuntimeMode: "self-hosted",
      providerSettings: {
        realtime_caption: { mode: "disabled" },
        transcription: { mode: "local", provider: "faster_whisper" },
      },
    },
  );
  assert.equal(env.ASR_MAIN_API_KEY, "synthetic-main");
  assert.equal(env.ASR_MAIN_CLIP_MODEL, undefined);
  assert.equal(env.ASR_SHORT2_API_KEY, "synthetic-short");
  assert.equal(env.ASR_SHORT2_FEATURES, "clip");
  assert.equal(env.ASR_UNUSED_API_KEY, undefined);
  assert.equal(env.TRANSCRIPTION_LOCAL_ENGINE, "sensevoice");
  assert.equal(env.PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR, "server");
});

test("a Desktop URL cannot redirect a worker or loopback credential", () => {
  const worker = "https://approved.invalid/api/transcribe";
  const local = "ws://127.0.0.1:8001/v1/realtime";
  const profilesEnv = {
    ASR_FILE_PROVIDER: "worker",
    ASR_FILE_ENDPOINT: worker,
    ASR_FILE_FEATURES: "podcast_transcription",
    ASR_FILE_API_KEY: "synthetic-worker",
    ASR_LIVE_PROVIDER: "voxtral",
    ASR_LIVE_ENDPOINT: local,
    ASR_LIVE_FEATURES: "live_cc",
    ASR_LIVE_API_KEY: "synthetic-loopback",
  };
  const launch = (fileUrl, liveUrl) =>
    localBackend(profilesEnv, {
      transcription: {
        mode: "remote",
        provider: "worker",
        endpointUrl: fileUrl,
      },
      realtime_caption: {
        mode: "local",
        provider: "voxtral",
        endpointUrl: liveUrl,
      },
    });
  assert.deepEqual(profiles(launch(worker, local)), profilesEnv);
  assert.deepEqual(
    profiles(launch(`${worker}/other`, "ws://localhost:9001/v1/realtime")),
    {},
  );
  const unsafe = localBackend(
    {
      ...profilesEnv,
      ASR_FILE_ENDPOINT: "http://10.invalid/api/transcribe",
      ASR_LIVE_ENDPOINT: "ws://outside.invalid/v1/realtime",
    },
    {
      transcription: { mode: "remote", provider: "worker" },
      realtime_caption: { mode: "remote", provider: "voxtral" },
    },
  );
  assert.deepEqual(profiles(unsafe), {});
});

test("local engine selection tunes the engine without assigning a Podcast route", () => {
  const child = localBackend(speech, {
    transcription: { mode: "local", provider: "faster_whisper" },
  });
  assert.equal(child.TRANSCRIPTION_LOCAL_ENGINE, "faster_whisper");
  assert.deepEqual(profiles(child), {});
});

test("malformed and duplicate assignments are rejected without exposing values", () => {
  for (const invalid of [
    { ASR_2MAIN_PROVIDER: "synthetic-secret" },
    { ASR_BAD_NAME_PROVIDER: "synthetic-secret" },
    { ASR_OTHER_PROVIDER: "synthetic-secret" },
    { ASR_MAIN_EXTRA: "synthetic-secret" },
    { ASR_MAIN_FEATURES: "synthetic-secret" },
    {
      ASR_OTHER_PROVIDER: "deepgram",
      ASR_OTHER_API_KEY: "synthetic-secret",
      ASR_OTHER_FEATURES: "clip",
    },
  ]) {
    assert.throws(
      () =>
        localBackend(
          { ...speech, ...invalid },
          {
            transcription: { mode: "remote", provider: "aliyun" },
          },
        ),
      (error) =>
        error.message.includes("ASR_") && !error.message.includes("synthetic"),
    );
  }
});

async function settingsFixture(t, { reads = [], renames = [] }) {
  function failNext(codes) {
    const code = codes.shift();
    if (code) throw Object.assign(new Error(code), { code });
  }
  const dir = await files.mkdtemp(path.join(tmpdir(), "desktop-settings-"));
  t.after(() => files.rm(dir, { recursive: true, force: true }));
  const settingsPath = path.join(dir, "desktop-settings.json");
  await files.writeFile(
    settingsPath,
    JSON.stringify({ desktopRuntimeMode: "cloud" }),
  );
  const delays = [];
  const { createDesktopSettingsStore } = loadDesktopTs(
    "main/desktopSettings.ts",
    {
      "node:crypto": crypto,
      "node:fs": {
        ...fs,
        readFileSync(...args) {
          failNext(reads);
          return fs.readFileSync(...args);
        },
      },
      "node:path": path,
      "node:timers/promises": { setTimeout: async (ms) => delays.push(ms) },
      "node:fs/promises": {
        ...files,
        async rename(from, to) {
          failNext(renames);
          await files.rename(from, to);
        },
      },
      "./outboundNetworkPolicy": {},
      "@noquitlingo/i18n": {
        normalizeUiLocalePreference: () => "system",
        isSupportedUiLocale: () => false,
        resolveUiLocale: () => ({ locale: "en-US" }),
      },
    },
    { process: { platform: "win32", pid: process.pid } },
  );
  const store = createDesktopSettingsStore({
    settingsPath,
    getPreferredSystemLanguages: () => ["en-US"],
  });
  return { store, dir, delays };
}

test("a transient Windows sharing violation keeps queued settings patches in order", async (t) => {
  const { store, delays } = await settingsFixture(t, {
    renames: ["EPERM", "EBUSY", "EACCES"],
  });
  const first = store.patchSettingsSnapshot({ cloudSyncEnabled: true });
  const second = store.patchSettingsSnapshot({ contextInspectorEnabled: true });
  await Promise.all([first, second]);
  const saved = store.readSettingsSnapshot();
  assert.equal(saved.cloudSyncEnabled, true);
  assert.equal(saved.contextInspectorEnabled, true);
  assert.equal(delays.length, 3);
  assert(delays[0] > 0 && delays[0] < delays[1] && delays[1] < delays[2]);
});

test("a patch retries a locked read but never merges defaults after an I/O failure", async (t) => {
  const { store } = await settingsFixture(t, { reads: ["EBUSY", "EIO"] });
  await assert.rejects(
    store.patchSettingsSnapshot({ cloudSyncEnabled: true }),
    {
      code: "EIO",
    },
  );
  const next = await store.patchSettingsSnapshot({
    contextInspectorEnabled: true,
  });
  assert.equal(next.desktopRuntimeMode, "cloud");
  assert.equal(next.cloudSyncEnabled, false);
});

test("a persistent lock preserves the old settings and removes the temporary file", async (t) => {
  const { store, dir, delays } = await settingsFixture(t, {
    renames: Array(20).fill("EPERM"),
  });
  await assert.rejects(
    store.patchSettingsSnapshot({ desktopRuntimeMode: "local-only" }),
    { code: "EPERM" },
  );
  assert.equal(store.readSettingsSnapshot().desktopRuntimeMode, "cloud");
  assert.deepEqual(await files.readdir(dir), ["desktop-settings.json"]);
  assert(delays.reduce((total, ms) => total + ms, 0) < 1000);
});
