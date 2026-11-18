import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDesktopSettingsStore,
  normalizeDesktopSettingsSnapshot,
  readDesktopSettingsSnapshotFromPath,
  writeDesktopSettingsSnapshotToPath,
} from "../out/main/desktopSettings.js";

const tempRoot = mkdtempSync(join(tmpdir(), "lumoralingo-settings-"));
const settingsPath = join(tempRoot, "desktop-settings.json");

try {
  const fresh = readDesktopSettingsSnapshotFromPath(settingsPath);
  assert.equal(fresh.desktopRuntimeMode, "unset");
  assert.equal(fresh.uiLocalePreference, "system");
  assert.equal(fresh.resolvedUiLocale, "en-US");
  assert.equal(fresh.backendBaseUrl, "");
  assert.equal(fresh.cloudSyncEnabled, false);
  assert.equal(fresh.localMergeRequired, false);
  assert.equal(
    fresh.network,
    undefined,
    "old settings do not override operator backend environment",
  );
  const trustedNetwork = { trustedDnsCidrs: ["198.18.0.0/16"] };
  assert.deepEqual(
    normalizeDesktopSettingsSnapshot({ network: trustedNetwork }).network,
    trustedNetwork,
  );
  for (const network of [
    null,
    {},
    [],
    { trustedDnsCidrs: ["198.18.0.1/16"] },
  ]) {
    assert.throws(
      () => normalizeDesktopSettingsSnapshot({ network }),
      TypeError,
    );
  }
  writeFileSync(
    settingsPath,
    JSON.stringify({
      desktopRuntimeMode: "self-hosted",
      backendBaseUrl: "https://own.example.test",
      extraSetting: "preserved",
      network: { trustedDnsCidrs: ["bad"] },
    }),
  );
  const invalidNetworkLogs = [];
  const failClosed = readDesktopSettingsSnapshotFromPath(
    settingsPath,
    (message) => invalidNetworkLogs.push(message),
  );
  assert.deepEqual(failClosed.network, { trustedDnsCidrs: [] });
  assert.equal(failClosed.desktopRuntimeMode, "self-hosted");
  assert.equal(failClosed.backendBaseUrl, "https://own.example.test");
  assert.equal(failClosed.extraSetting, "preserved");
  assert.equal(invalidNetworkLogs.length, 1);

  const invalid = normalizeDesktopSettingsSnapshot({
    desktopRuntimeMode: "invalid",
    uiLocalePreference: "zh-TW",
    resolvedUiLocale: "zh-TW",
    backendBaseUrl: " https://api.example.com/ ",
    cloudSyncEnabled: "yes",
    localMergeRequired: 1,
    providerSettings: {
      ai: {
        mode: "bad",
        endpointUrl: " http://127.0.0.1:11434 ",
        configured: true,
      },
      unknown_provider: {
        mode: "local",
        endpointUrl: "http://127.0.0.1:9999",
      },
    },
  });
  assert.equal(invalid.desktopRuntimeMode, "unset");
  assert.equal(invalid.uiLocalePreference, "zh-TW");
  assert.equal(invalid.resolvedUiLocale, "zh-TW");
  assert.equal(invalid.backendBaseUrl, "https://api.example.com/");
  assert.equal(invalid.cloudSyncEnabled, false);
  assert.equal(invalid.localMergeRequired, false);
  assert.equal(invalid.dictionaryArtifactDir, "");
  assert.deepEqual(invalid.providerSettings, {
    ai: {
      mode: "disabled",
      provider: "",
      endpointUrl: "http://127.0.0.1:11434",
      configured: false,
    },
  });

  await writeDesktopSettingsSnapshotToPath(settingsPath, {
    desktopRuntimeMode: "local-only",
    uiLocalePreference: "zh-CN",
    resolvedUiLocale: "zh-CN",
    backendBaseUrl: " http://127.0.0.1:8000 ",
    cloudSyncEnabled: false,
    localMergeRequired: true,
    dictionaryArtifactDir: " C:\\Users\\Ada\\Dictionaries\\runtime-artifacts ",
    providerSettings: {
      ai: {
        mode: "local",
        provider: "ollama",
        endpointUrl: " http://127.0.0.1:11434 ",
      },
      voice: {
        mode: "remote",
        provider: "azure",
        endpointUrl: " https://voice.example.test/api ",
      },
    },
    extraSetting: "kept",
    network: trustedNetwork,
  });

  const commitObservations = [];
  const settingsStore = createDesktopSettingsStore({
    settingsPath,
    onDidCommit: async (previousSettings, nextSettings) => {
      const persistedAtHook = readDesktopSettingsSnapshotFromPath(settingsPath);
      assert.deepEqual(persistedAtHook, nextSettings);
      commitObservations.push({ previousSettings, nextSettings });
    },
  });

  const runtimePatch = await settingsStore.patchSettingsSnapshot({
    backendBaseUrl: " https://cloud.example.test/api ",
    desktopRuntimeMode: "cloud",
    backendOverrideEnabled: true,
    cloudSyncEnabled: true,
    localMergeRequired: false,
  });
  assert.equal(runtimePatch.backendBaseUrl, "https://cloud.example.test/api");
  assert.equal(runtimePatch.uiLocalePreference, "zh-CN");
  assert.equal(runtimePatch.resolvedUiLocale, "zh-CN");
  assert.equal(
    runtimePatch.dictionaryArtifactDir,
    "C:\\Users\\Ada\\Dictionaries\\runtime-artifacts",
  );
  assert.equal(runtimePatch.extraSetting, "kept");
  assert.deepEqual(runtimePatch.network, trustedNetwork);
  assert.equal(runtimePatch.providerSettings.ai.provider, "ollama");
  assert.equal(runtimePatch.providerSettings.voice.provider, "azure");

  const providerPatch = await settingsStore.patchSettingsSnapshot({
    providerSettings: {
      ai: {
        endpointUrl: " http://127.0.0.1:22434/v1 ",
      },
    },
  });
  assert.equal(providerPatch.desktopRuntimeMode, "cloud");
  assert.equal(providerPatch.providerSettings.ai.mode, "local");
  assert.equal(providerPatch.providerSettings.ai.provider, "ollama");
  assert.equal(
    providerPatch.providerSettings.ai.endpointUrl,
    "http://127.0.0.1:22434/v1",
  );
  assert.equal(providerPatch.providerSettings.voice.provider, "azure");

  const [downloadPatch, artifactPatch, transcriptionPatch] = await Promise.all([
    settingsStore.patchSettingsSnapshot({
      desktopContentDownloadDir: "C:\\Downloads\\Lumora",
    }),
    settingsStore.patchSettingsSnapshot({
      dictionaryArtifactDir: " C:\\Dicts\\next ",
    }),
    settingsStore.patchSettingsSnapshot({
      providerSettings: {
        transcription: {
          mode: "remote",
          provider: "faster-whisper",
          endpointUrl: " http://127.0.0.1:9000/api/transcribe ",
        },
      },
    }),
  ]);
  assert.equal(
    downloadPatch.desktopContentDownloadDir,
    "C:\\Downloads\\Lumora",
  );
  assert.equal(artifactPatch.dictionaryArtifactDir, "C:\\Dicts\\next");
  assert.equal(
    transcriptionPatch.providerSettings.transcription.provider,
    "faster-whisper",
  );

  const afterConcurrentPatches = settingsStore.readSettingsSnapshot();
  assert.equal(
    afterConcurrentPatches.desktopContentDownloadDir,
    "C:\\Downloads\\Lumora",
  );
  assert.equal(afterConcurrentPatches.dictionaryArtifactDir, "C:\\Dicts\\next");
  assert.equal(afterConcurrentPatches.providerSettings.ai.provider, "ollama");
  assert.equal(afterConcurrentPatches.providerSettings.voice.provider, "azure");
  assert.equal(
    afterConcurrentPatches.providerSettings.transcription.provider,
    "faster-whisper",
  );

  const beforeFailedWrite = readFileSync(settingsPath, "utf8");
  await assert.rejects(
    settingsStore.patchSettingsSnapshot({
      network: { trustedDnsCidrs: ["0.0.0.0/0"] },
    }),
    TypeError,
  );
  assert.equal(readFileSync(settingsPath, "utf8"), beforeFailedWrite);
  const circularValue = {};
  circularValue.self = circularValue;
  await assert.rejects(
    settingsStore.patchSettingsSnapshot({
      invalidCircularValue: circularValue,
    }),
    /circular/i,
  );
  assert.equal(readFileSync(settingsPath, "utf8"), beforeFailedWrite);
  assert.deepEqual(
    readdirSync(tempRoot).filter((name) => name.endsWith(".tmp")),
    [],
  );

  const recovered = await settingsStore.patchSettingsSnapshot({
    queueRecoveredAfterFailure: true,
  });
  assert.equal(recovered.queueRecoveredAfterFailure, true);
  assert.equal(commitObservations.length, 6);
  assert.equal(
    commitObservations.at(-1).previousSettings.queueRecoveredAfterFailure,
    undefined,
  );

  const persisted = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(persisted.desktopRuntimeMode, "cloud");
  assert.equal(persisted.backendBaseUrl, "https://cloud.example.test/api");
  assert.equal(persisted.dictionaryArtifactDir, "C:\\Dicts\\next");
  assert.equal(persisted.extraSetting, "kept");
  assert.equal(persisted.providerSettings.ai.provider, "ollama");
  assert.equal(persisted.providerSettings.voice.provider, "azure");
  assert.equal(persisted.providerSettings.transcription.configured, true);
  const queuedBeforeFreeze = settingsStore.patchSettingsSnapshot({
    queuedBeforeRecovery: true,
  });
  const frozen = settingsStore.freezeWrites();
  await assert.rejects(
    settingsStore.patchSettingsSnapshot({ mustNotWrite: true }),
    /settings_busy/,
  );
  const release = await frozen;
  await queuedBeforeFreeze;
  assert.equal(settingsStore.readSettingsSnapshot().queuedBeforeRecovery, true);
  assert.equal(settingsStore.readSettingsSnapshot().mustNotWrite, undefined);
  release();
  await settingsStore.patchSettingsSnapshot({ writesResumed: true });
  assert.equal(settingsStore.readSettingsSnapshot().writesResumed, true);
  assert.deepEqual(
    settingsStore.readSettingsSnapshot().network,
    trustedNetwork,
  );
  await settingsStore.patchSettingsSnapshot({
    network: { trustedDnsCidrs: [] },
  });
  assert.deepEqual(settingsStore.readSettingsSnapshot().network, {
    trustedDnsCidrs: [],
  });
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
