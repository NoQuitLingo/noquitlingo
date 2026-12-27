import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeDesktopNetworkSettings } from "./outboundNetworkPolicy";
import {
  DEFAULT_UI_LOCALE,
  DEFAULT_UI_LOCALE_PREFERENCE,
  isSupportedUiLocale,
  normalizeUiLocalePreference,
  resolveUiLocale,
} from "@noquitlingo/i18n";
import type {
  DesktopProviderConfig,
  DesktopProviderDomain,
  DesktopProviderMode,
  DesktopProviderSettings,
  DesktopRuntimeMode,
  DesktopSettingsPatch,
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
  uiLocalePreference: DEFAULT_UI_LOCALE_PREFERENCE,
  resolvedUiLocale: DEFAULT_UI_LOCALE,
  backendBaseUrl: "",
  backendOverrideEnabled: false,
  cloudSyncEnabled: false,
  localMergeRequired: false,
  dictionaryArtifactDir: "",
  providerSettings: {},
  contextInspectorEnabled: false,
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
    ...(source.network !== undefined
      ? { network: normalizeDesktopNetworkSettings(source.network) }
      : {}),
    desktopRuntimeMode: normalizeRuntimeMode(source.desktopRuntimeMode),
    uiLocalePreference: normalizeUiLocalePreference(source.uiLocalePreference),
    resolvedUiLocale: isSupportedUiLocale(source.resolvedUiLocale)
      ? source.resolvedUiLocale
      : DEFAULT_DESKTOP_SETTINGS_SNAPSHOT.resolvedUiLocale,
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
    dictionaryArtifactDir: normalizeOptionalString(
      source.dictionaryArtifactDir,
    ),
    providerSettings: normalizeProviderSettings(source.providerSettings),
    contextInspectorEnabled:
      typeof source.contextInspectorEnabled === "boolean"
        ? source.contextInspectorEnabled
        : DEFAULT_DESKTOP_SETTINGS_SNAPSHOT.contextInspectorEnabled,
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
  purpose: "read" | "patch" = "read",
): DesktopSettingsSnapshot {
  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8"));
    if (isRecord(raw) && raw.network !== undefined) {
      try {
        raw.network = normalizeDesktopNetworkSettings(raw.network);
      } catch {
        // A bad network field must not reset accounts/runtime/provider settings.
        raw.network = { trustedDnsCidrs: [] };
        logDesktop?.(
          "Invalid Desktop network settings; additional DNS trust disabled.",
        );
      }
    }
    return normalizeDesktopSettingsSnapshot(raw);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { ...DEFAULT_DESKTOP_SETTINGS_SNAPSHOT };
    // A read fallback is not a safe merge base for an existing locked file.
    if (purpose === "patch" && code) throw error;
    logDesktop?.(
      `Failed to read desktop settings snapshot: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { ...DEFAULT_DESKTOP_SETTINGS_SNAPSHOT };
  }
}

// Windows handles can briefly deny reads or atomic replacement. Keep the
// patch queue held and retry only the blocked operation, never the commit hook.
const WINDOWS_SETTINGS_BACKOFF_MS = [25, 50, 100, 200];

async function retrySettingsFileAccess<T>(
  work: () => T | Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const wait = WINDOWS_SETTINGS_BACKOFF_MS[attempt];
      const code = (error as NodeJS.ErrnoException)?.code;
      if (
        process.platform !== "win32" ||
        wait === undefined ||
        (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")
      )
        throw error;
      await delay(wait);
    }
  }
}

async function writeNormalizedDesktopSettingsAtomically(
  settingsPath: string,
  normalized: DesktopSettingsSnapshot,
): Promise<void> {
  const settingsDirectory = dirname(settingsPath);
  const serialized = JSON.stringify(normalized, null, 2);
  const temporaryPath = join(
    settingsDirectory,
    `.${basename(settingsPath)}.${process.pid}.${randomUUID()}.tmp`,
  );

  await mkdir(settingsDirectory, { recursive: true });
  try {
    await writeFile(temporaryPath, serialized, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await retrySettingsFileAccess(() => rename(temporaryPath, settingsPath));
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

export async function writeDesktopSettingsSnapshotToPath(
  settingsPath: string,
  rawSettings: unknown,
): Promise<DesktopSettingsSnapshot> {
  const normalized = normalizeDesktopSettingsSnapshot(rawSettings);
  await writeNormalizedDesktopSettingsAtomically(settingsPath, normalized);
  return normalized;
}

function mergeDesktopSettingsPatch(
  current: DesktopSettingsSnapshot,
  rawPatch: unknown,
): DesktopSettingsSnapshot {
  if (!isRecord(rawPatch)) {
    throw new TypeError("Desktop settings patch must be an object.");
  }

  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(rawPatch)) {
    if (key !== "providerSettings" && value !== undefined) {
      merged[key] = value;
    }
  }

  if (isRecord(rawPatch.providerSettings)) {
    const currentProviderSettings = isRecord(current.providerSettings)
      ? current.providerSettings
      : {};
    const mergedProviderSettings: Record<string, unknown> = {
      ...currentProviderSettings,
    };

    for (const domain of VALID_PROVIDER_DOMAINS) {
      const domainPatch = rawPatch.providerSettings[domain];
      if (!isRecord(domainPatch)) {
        continue;
      }
      const currentDomain = isRecord(currentProviderSettings[domain])
        ? currentProviderSettings[domain]
        : {};
      mergedProviderSettings[domain] = {
        ...currentDomain,
        ...Object.fromEntries(
          Object.entries(domainPatch).filter(
            ([, value]) => value !== undefined,
          ),
        ),
      };
    }
    merged.providerSettings = mergedProviderSettings;
  }

  return normalizeDesktopSettingsSnapshot(merged);
}

export type DesktopSettingsCommitHook = (
  previousSettings: DesktopSettingsSnapshot,
  nextSettings: DesktopSettingsSnapshot,
) => void | Promise<void>;

export type DesktopSettingsStoreOptions = {
  settingsPath: string;
  getPreferredSystemLanguages?: () => readonly string[];
  logDesktop?: (message: string) => void;
  onDidCommit?: DesktopSettingsCommitHook;
};

export type DesktopSettingsStore = {
  readSettingsSnapshot: () => DesktopSettingsSnapshot;
  patchSettingsSnapshot: (
    patch: DesktopSettingsPatch,
  ) => Promise<DesktopSettingsSnapshot>;
  freezeWrites: () => Promise<() => void>;
};

export function createDesktopSettingsStore({
  settingsPath,
  getPreferredSystemLanguages,
  logDesktop,
  onDidCommit,
}: DesktopSettingsStoreOptions): DesktopSettingsStore {
  let patchQueue: Promise<void> = Promise.resolve();
  let writesFrozen = false;

  const readSettingsSnapshot = () =>
    readDesktopSettingsSnapshotFromPath(settingsPath, logDesktop);

  const patchSettingsSnapshot = (
    patch: DesktopSettingsPatch,
  ): Promise<DesktopSettingsSnapshot> => {
    if (writesFrozen)
      return Promise.reject(new Error("recovery.settings_busy"));
    const pendingPatch = patchQueue.then(async () => {
      const previousSettings = await retrySettingsFileAccess(() =>
        readDesktopSettingsSnapshotFromPath(settingsPath, logDesktop, "patch"),
      );
      const nextSettings = mergeDesktopSettingsPatch(previousSettings, patch);
      // Resolve against this queued patch, not an earlier best-effort read.
      if (getPreferredSystemLanguages) {
        nextSettings.resolvedUiLocale = resolveUiLocale({
          preference: nextSettings.uiLocalePreference,
          preferredLanguages: getPreferredSystemLanguages(),
        }).locale;
      }
      await writeNormalizedDesktopSettingsAtomically(
        settingsPath,
        nextSettings,
      );
      await onDidCommit?.(previousSettings, nextSettings);
      return nextSettings;
    });

    patchQueue = pendingPatch.then(
      () => undefined,
      () => undefined,
    );
    return pendingPatch;
  };

  return {
    readSettingsSnapshot,
    patchSettingsSnapshot,
    async freezeWrites() {
      if (writesFrozen) throw new Error("recovery.settings_busy");
      writesFrozen = true;
      await patchQueue;
      return () => {
        writesFrozen = false;
      };
    },
  };
}
