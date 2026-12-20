import {
  normalizeDesktopNetworkSettings,
  type DesktopNetworkSettings,
} from "./outboundNetworkPolicy";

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

  const transcription = providerSettings.transcription;
  if (isProviderConfigEnabled(transcription)) {
    const provider = normalizeProviderName(transcription?.provider);
    const endpointUrl = normalizeText(transcription?.endpointUrl);
    if (
      [
        "sensevoice",
        "faster_whisper",
        "qwen3_asr",
        "cohere_transcribe",
      ].includes(provider)
    ) {
      env.TRANSCRIPTION_LOCAL_ENGINE = provider;
    }
    if (endpointUrl) {
      env.TRANSCRIPTION_REMOTE_URL = endpointUrl;
    }
  }

  const realtimeCaption = providerSettings.realtime_caption;
  if (isProviderConfigEnabled(realtimeCaption)) {
    const provider = normalizeProviderName(realtimeCaption?.provider);
    const endpointUrl = normalizeText(realtimeCaption?.endpointUrl);
    if (provider) {
      env.REALTIME_CAPTION_PROVIDER = provider;
      env.REALTIME_CAPTION_ENABLED_PROVIDERS = provider;
    }
    if (endpointUrl && provider === "xfyun_rtasr") {
      env.XFYUN_RTASR_WS_URL = endpointUrl;
    } else if (endpointUrl && provider === "voxtral") {
      env.REALTIME_CAPTION_DEFAULT_WS_URL = endpointUrl;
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

  const realtimeCaptionProvider = normalizeProviderName(
    providerSettings?.realtime_caption?.provider,
  );
  const realtimeCaptionUsesDashScope =
    isProviderConfigEnabled(providerSettings?.realtime_caption) &&
    ["fun_asr", "funasr", "dashscope", "aliyun"].includes(
      realtimeCaptionProvider,
    );

  if (
    !isProviderConfigEnabled(providerSettings?.ai) &&
    !realtimeCaptionUsesDashScope
  ) {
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

  if (!isProviderConfigEnabled(providerSettings?.transcription)) {
    env.TRANSCRIPTION_LOCAL_ENGINE = "disabled";
    env.TRANSCRIPTION_REMOTE_URL = "";
    env.TRANSCRIPTION_REMOTE_PROVIDER = "";
    env.TRANSCRIPTION_REMOTE_API_KEY = "";
    env.TRANSCRIPTION_REMOTE_MODEL = "";
  }

  if (!isProviderConfigEnabled(providerSettings?.realtime_caption)) {
    env.REALTIME_CAPTION_PROVIDER = "disabled";
    env.REALTIME_CAPTION_ENABLED_PROVIDERS = "[]";
    env.REALTIME_CAPTION_API_KEY = "";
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
  const env: NodeJS.ProcessEnv = { ...baseEnv };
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
    env.LUMORALINGO_LOCAL_DATABASE_PATH = localDatabasePath;
  }

  if (isLocalOnly) {
    applyLocalOnlyProviderDefaults(env, localDatabaseOptions.providerSettings);
  }
  applyDesktopProviderEnv(env, localDatabaseOptions.providerSettings);

  return env;
}
