import {
  normalizeDesktopNetworkSettings,
  type DesktopNetworkSettings,
} from "./outboundNetworkPolicy";
import { buildManagedAsrEnv } from "./managedAsrEnv";

export type ManagedBackendLocalDatabaseOptions = {
  network?: DesktopNetworkSettings;
  desktopRuntimeMode?: string;
  localDatabasePath?: string;
  providerSettings?: DesktopProviderSettings;
};

export type DesktopProviderDomain =
  "ai" | "voice" | "ocr" | "transcription" | "realtime_caption";

export type DesktopProviderMode = "disabled" | "local" | "remote";

export type DesktopProviderConfig = {
  mode?: DesktopProviderMode;
  provider?: string;
  endpointUrl?: string;
  configured?: boolean;
};

export type DesktopProviderSettings = Partial<
  Record<DesktopProviderDomain, DesktopProviderConfig>
>;

function normalizeText(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeProviderName(value: string | undefined): string {
  return normalizeText(value).toLowerCase();
}

function isProviderConfigEnabled(
  config: DesktopProviderConfig | undefined,
): boolean {
  if (!config || config.mode === "disabled") {
    return false;
  }
  return (
    config.configured === true ||
    Boolean(normalizeText(config.provider)) ||
    Boolean(normalizeText(config.endpointUrl))
  );
}

function applyDesktopProviderEnv(
  env: NodeJS.ProcessEnv,
  providerSettings: DesktopProviderSettings | undefined,
): void {
  if (!providerSettings) {
    return;
  }

  const ai = providerSettings.ai;
  const aiEndpoint = normalizeText(ai?.endpointUrl);
  if (
    isProviderConfigEnabled(ai) &&
    normalizeProviderName(ai?.provider) === "dashscope" &&
    aiEndpoint
  ) {
    env.DASHSCOPE_COMPATIBLE_BASE_URL = aiEndpoint;
  }

  const ocr = providerSettings.ocr;
  if (isProviderConfigEnabled(ocr)) {
    const provider = normalizeProviderName(ocr?.provider);
    if (["local", "official_api", "disabled", "fake"].includes(provider)) {
      env.CONTENT_OCR_PROVIDER = provider;
    }
  }
}

function matchesPrimaryEndpoint(
  env: NodeJS.ProcessEnv,
  ai: DesktopProviderConfig | undefined,
): boolean {
  const baseUrl = normalizeText(env.LLM_PRIMARY_BASE_URL);
  if (
    !isProviderConfigEnabled(ai) ||
    !baseUrl ||
    !normalizeText(env.LLM_PRIMARY_API_KEY) ||
    !normalizeText(env.LLM_PRIMARY_MODEL)
  ) {
    return false;
  }

  // A Desktop selection can opt into an endpoint, never redirect its API key.
  const address = normalizeText(ai?.endpointUrl);
  if (address) {
    return address.replace(/\/+$/, "") === baseUrl.replace(/\/+$/, "");
  }
  const provider = normalizeProviderName(ai?.provider);
  return (
    ai?.mode === "remote" &&
    Boolean(provider) &&
    provider === env.LLM_PRIMARY_PROVIDER
  );
}

function applyLocalOnlyProviderDefaults(
  env: NodeJS.ProcessEnv,
  providerSettings: DesktopProviderSettings | undefined,
): void {
  // Never inherit a second, unselected destination in Local-Only mode.
  for (const role of ["PRIMARY", "FALLBACK"]) {
    if (
      role === "PRIMARY" &&
      matchesPrimaryEndpoint(env, providerSettings?.ai)
    ) {
      continue;
    }
    for (const field of ["BASE_URL", "API_KEY", "MODEL"]) {
      env[`LLM_${role}_${field}`] = "";
    }
    env[`LLM_${role}_EXTRA_BODY`] = "{}";
    env[`LLM_${role}_PROVIDER`] = "openai";
  }

  // Speech synthesis no longer inherits the broad voice domain. Preserve any
  // explicit backend override; an absent value uses the backend's Edge default.

  if (!isProviderConfigEnabled(providerSettings?.ai)) {
    env.DASHSCOPE_API_KEY = "";
  }

  const speechSynthesisProvider = normalizeProviderName(
    env.SPEECH_SYNTHESIS_PROVIDER,
  );
  if (
    !isProviderConfigEnabled(providerSettings?.voice) &&
    speechSynthesisProvider !== "deepgram"
  ) {
    env.DEEPGRAM_API_KEY = "";
  }

  if (!isProviderConfigEnabled(providerSettings?.ocr)) {
    env.CONTENT_OCR_PROVIDER = "disabled";
    env.BAIDU_AISTUDIO_ACCESS_TOKEN = "";
  }
}

export function buildSqliteDatabaseUrl(databasePath: string): string {
  const normalized = databasePath.trim().replace(/\\/g, "/");
  if (!normalized) {
    return "";
  }
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `sqlite+aiosqlite:///${normalized}`;
  }
  if (normalized.startsWith("/")) {
    return `sqlite+aiosqlite:////${normalized.slice(1)}`;
  }
  return `sqlite+aiosqlite:///${normalized}`;
}

export function buildManagedBackendContentEnv(
  baseEnv: NodeJS.ProcessEnv,
  contentDownloadDir: string,
  bundledArchiveToolPath = "",
  localDatabaseOptions: ManagedBackendLocalDatabaseOptions = {},
): NodeJS.ProcessEnv {
  const env = buildManagedAsrEnv(baseEnv, localDatabaseOptions);
  if (localDatabaseOptions.network !== undefined) {
    // Only spawned, Desktop-owned processes receive this local policy. An
    // explicit empty list withdraws trust; absent settings preserve operator env.
    env.PODCAST_TRUSTED_DNS_CIDRS = JSON.stringify(
      normalizeDesktopNetworkSettings(localDatabaseOptions.network)
        .trustedDnsCidrs,
    );
  }
  const normalizedDir = contentDownloadDir.trim();
  if (normalizedDir) {
    env.CONTENT_ROOT = normalizedDir;
  }

  const normalizedBundledArchiveToolPath = bundledArchiveToolPath.trim();
  if (normalizedBundledArchiveToolPath && !env.COMIC_ARCHIVE_BUNDLED_TOOL) {
    env.COMIC_ARCHIVE_BUNDLED_TOOL = normalizedBundledArchiveToolPath;
  }

  const localDatabasePath =
    localDatabaseOptions.localDatabasePath?.trim() || "";
  const isLocalOnly =
    localDatabaseOptions.desktopRuntimeMode === "local-only" &&
    Boolean(localDatabasePath);
  if (
    localDatabaseOptions.desktopRuntimeMode === "local-only" &&
    localDatabasePath
  ) {
    env.DATABASE_URL = buildSqliteDatabaseUrl(localDatabasePath);
    env.NOQUITLINGO_LOCAL_DATABASE_PATH = localDatabasePath;
  }

  if (isLocalOnly) {
    applyLocalOnlyProviderDefaults(env, localDatabaseOptions.providerSettings);
  }
  applyDesktopProviderEnv(env, localDatabaseOptions.providerSettings);

  return env;
}
