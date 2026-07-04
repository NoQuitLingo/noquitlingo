import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizeDesktopSettingsSnapshot,
  readDesktopSettingsSnapshotFromPath,
  writeDesktopSettingsSnapshotToPath,
} from "../out/main/desktopSettings.js";

const tempRoot = mkdtempSync(join(tmpdir(), "lumoralingo-settings-"));
const settingsPath = join(tempRoot, "desktop-settings.json");

try {
  const fresh = readDesktopSettingsSnapshotFromPath(settingsPath);
  assert.equal(fresh.desktopRuntimeMode, "unset");
  assert.equal(fresh.backendBaseUrl, "");
  assert.equal(fresh.cloudSyncEnabled, false);
  assert.equal(fresh.localMergeRequired, false);

  const invalid = normalizeDesktopSettingsSnapshot({
    desktopRuntimeMode: "invalid",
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

  const written = await writeDesktopSettingsSnapshotToPath(settingsPath, {
    desktopRuntimeMode: "local-only",
    backendBaseUrl: " http://127.0.0.1:8000 ",
    cloudSyncEnabled: false,
    localMergeRequired: true,
    dictionaryArtifactDir: " C:\\Users\\Ada\\Dictionaries\\runtime-artifacts ",
    providerSettings: {
      transcription: {
        mode: "remote",
        provider: "faster-whisper",
        endpointUrl: " http://127.0.0.1:9000/api/transcribe ",
      },
    },
    extraSetting: "kept",
  });
  assert.equal(written.desktopRuntimeMode, "local-only");
  assert.equal(written.backendBaseUrl, "http://127.0.0.1:8000");
  assert.equal(written.localMergeRequired, true);
  assert.equal(
    written.dictionaryArtifactDir,
    "C:\\Users\\Ada\\Dictionaries\\runtime-artifacts",
  );
  assert.equal(written.extraSetting, "kept");
  assert.deepEqual(written.providerSettings.transcription, {
    mode: "remote",
    provider: "faster-whisper",
    endpointUrl: "http://127.0.0.1:9000/api/transcribe",
    configured: true,
  });

  const persisted = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(persisted.desktopRuntimeMode, "local-only");
  assert.equal(persisted.backendBaseUrl, "http://127.0.0.1:8000");
  assert.equal(
    persisted.dictionaryArtifactDir,
    "C:\\Users\\Ada\\Dictionaries\\runtime-artifacts",
  );
  assert.equal(persisted.extraSetting, "kept");
  assert.equal(persisted.providerSettings.transcription.configured, true);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
