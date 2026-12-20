import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as files from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

test("Local-Only uses only the selected text AI endpoint without forwarding its key elsewhere", () => {
  const { buildManagedBackendContentEnv } = loadDesktopTs(
    "main/managedBackendEnv.ts",
    { "./outboundNetworkPolicy": {} },
  );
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
      "@lumoralingo/i18n": {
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
