import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  DesktopProviderConfig,
  DesktopProviderDomain,
  DesktopProviderMode,
  DesktopProviderSettings,
  DesktopRuntimeMode,
  DesktopSettingsSnapshot,
} from "../shared/ipc";

const VALID_RUNTIME_MODES = new Set<DesktopRuntimeMode>([
  "unset",
  "cloud",
  "local-only",
  "self-hosted",
]);

const VALID_PROVIDER_DOMAINS: DesktopProviderDomain[] = [
  "ai",
  "voice",
  "ocr",
  "transcription",
  "realtime_caption",
];

const VALID_PROVIDER_MODES = new Set<DesktopProviderMode>([
  "disabled",
  "local",
  "remote",
]);

export const DEFAULT_DESKTOP_SETTINGS_SNAPSHOT: DesktopSettingsSnapshot = {
  desktopRuntimeMode: "unset",
  backendBaseUrl: "",
  backendOverrideEnabled: false,
  cloudSyncEnabled: false,
  localMergeRequired: false,
  dictionaryArtifactDir: "",
  providerSettings: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeRuntimeMode(value: unknown): DesktopRuntimeMode {
  return typeof value === "string" &&
    VALID_RUNTIME_MODES.has(value as DesktopRuntimeMode)
    ? (value as DesktopRuntimeMode)
    : "unset";
}

function normalizeProviderMode(value: unknown): DesktopProviderMode {
  return typeof value === "string" &&
    VALID_PROVIDER_MODES.has(value as DesktopProviderMode)
    ? (value as DesktopProviderMode)
    : "disabled";
}

function normalizeOptionalString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeProviderConfig(raw: unknown): DesktopProviderConfig {
  const source = isRecord(raw) ? raw : {};
  const mode = normalizeProviderMode(source.mode);
  const provider = normalizeOptionalString(source.provider);
  const endpointUrl = normalizeOptionalString(source.endpointUrl);
  const configured =
    mode !== "disabled" &&
    (source.configured === true || Boolean(provider || endpointUrl));

  return {
    mode,
    provider,
    endpointUrl,
    configured,
  };
}

function normalizeProviderSettings(raw: unknown): DesktopProviderSettings {
  if (!isRecord(raw)) {
    return {};
  }

  const providerSettings: DesktopProviderSettings = {};
  for (const domain of VALID_PROVIDER_DOMAINS) {
    if (Object.prototype.hasOwnProperty.call(raw, domain)) {
      providerSettings[domain] = normalizeProviderConfig(raw[domain]);
    }
  }
  return providerSettings;
}

export function normalizeDesktopSettingsSnapshot(
  raw: unknown,
): DesktopSettingsSnapshot {
  const source = isRecord(raw) ? raw : {};
  const backendBaseUrl =
    typeof source.backendBaseUrl === "string"
      ? source.backendBaseUrl.trim()
      : DEFAULT_DESKTOP_SETTINGS_SNAPSHOT.backendBaseUrl;

  return {
    ...source,
    desktopRuntimeMode: normalizeRuntimeMode(source.desktopRuntimeMode),
    backendBaseUrl,
    backendOverrideEnabled:
      typeof source.backendOverrideEnabled === "boolean"
        ? source.backendOverrideEnabled
        : DEFAULT_DESKTOP_SETTINGS_SNAPSHOT.backendOverrideEnabled,
    cloudSyncEnabled:
      typeof source.cloudSyncEnabled === "boolean"
        ? source.cloudSyncEnabled
        : DEFAULT_DESKTOP_SETTINGS_SNAPSHOT.cloudSyncEnabled,
    localMergeRequired:
      typeof source.localMergeRequired === "boolean"
        ? source.localMergeRequired
        : DEFAULT_DESKTOP_SETTINGS_SNAPSHOT.localMergeRequired,
    dictionaryArtifactDir: normalizeOptionalString(source.dictionaryArtifactDir),
    providerSettings: normalizeProviderSettings(source.providerSettings),
  };
}

export function normalizeDictionaryArtifactDirFromSettings(
  raw: unknown,
): string {
  const source = isRecord(raw) ? raw : {};
  return normalizeOptionalString(source.dictionaryArtifactDir);
}

export function readDesktopSettingsSnapshotFromPath(
  settingsPath: string,
  logDesktop?: (message: string) => void,
): DesktopSettingsSnapshot {
  try {
    if (!existsSync(settingsPath)) {
      return { ...DEFAULT_DESKTOP_SETTINGS_SNAPSHOT };
    }

    const raw = readFileSync(settingsPath, "utf8");
    return normalizeDesktopSettingsSnapshot(JSON.parse(raw));
  } catch (error) {
    logDesktop?.(
      `Failed to read desktop settings snapshot: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { ...DEFAULT_DESKTOP_SETTINGS_SNAPSHOT };
  }
}

export async function writeDesktopSettingsSnapshotToPath(
  settingsPath: string,
  rawSettings: unknown,
): Promise<DesktopSettingsSnapshot> {
  const normalized = normalizeDesktopSettingsSnapshot(rawSettings);
  await mkdir(dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, JSON.stringify(normalized, null, 2), "utf8");
  return normalized;
}
