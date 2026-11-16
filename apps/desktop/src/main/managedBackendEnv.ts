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
  if (isProviderConfigEnabled(ai)) {
    const provider = normalizeProviderName(ai?.provider);
    const endpointUrl = normalizeText(ai?.endpointUrl);
    if (["deepseek", "minimax", "dashscope"].includes(provider)) {
      env.LLM_PROVIDER = provider;
    }
    if (endpointUrl && provider === "deepseek") {
      env.DEEPSEEK_BASE_URL = endpointUrl;
    } else if (endpointUrl && provider === "minimax") {
      env.MINIMAX_BASE_URL = endpointUrl;
    } else if (endpointUrl && provider === "dashscope") {
      env.DASHSCOPE_COMPATIBLE_BASE_URL = endpointUrl;
    }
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

function applyLocalOnlyProviderDefaults(
  env: NodeJS.ProcessEnv,
  providerSettings: DesktopProviderSettings | undefined,
): void {
  // Local-Only AI is selected by Desktop's explicit provider settings below.
  // Inherited generic server endpoints must not override that selection or
  // enable a paid fallback behind a disabled local AI domain.
  for (const role of ["PRIMARY", "FALLBACK"]) {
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

  if (!isProviderConfigEnabled(providerSettings?.ai)) {
    env.DEEPSEEK_API_KEY = "";
    env.MINIMAX_API_KEY = "";
    if (!realtimeCaptionUsesDashScope) {
      env.DASHSCOPE_API_KEY = "";
    }
    env.ZHIPU_API_KEY = "";
    env.ENABLE_IMAGE_GENERATION = "false";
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
