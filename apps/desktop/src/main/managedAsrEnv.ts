import { isolatedChildEnv } from "./isolatedChildEnv.mjs";
import type {
  DesktopProviderConfig,
  ManagedBackendLocalDatabaseOptions,
} from "./managedBackendEnv";

const CAPTION_FEATURES = ["live_cc", "dictation", "podcast_alignment"];
const LOCAL_ENGINES = [
  "sensevoice",
  "faster_whisper",
  "qwen3_asr",
  "cohere_transcribe",
  "cohere_transcribe_2_nano",
];
const PROFILE_FIELDS: Record<string, string[]> = {
  aliyun: [
    "WORKSPACE_HOST",
    "API_KEY",
    "REALTIME_MODEL",
    "CLIP_MODEL",
    "FILE_HOST",
    "FILE_MODEL",
  ],
  deepgram: ["API_KEY"],
  voxtral: ["ENDPOINT", "API_KEY", "REALTIME_MODEL"],
  xfyun: ["APP_ID", "ACCESS_KEY_ID", "ACCESS_KEY_SECRET", "LANGUAGE"],
  worker: ["ENDPOINT", "API_KEY"],
  local: [],
};
const WORKSPACE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/;
const LOOPBACK =
  /^(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;

type Profile = Record<string, string>;

// These are destination checks for handing a credential to a child. The App
// still resolves model support, permissions and the actual transport.
function profileDestination(
  profile: Profile,
  feature: string,
): string | undefined {
  const { PROVIDER: provider, API_KEY: key, ENDPOINT: endpoint } = profile;
  const file = feature === "podcast_transcription";
  const streaming = feature === "live_cc" || feature === "dictation";
  switch (provider) {
    case "aliyun": {
      const host = profile.WORKSPACE_HOST?.toLowerCase();
      const workspace = WORKSPACE.exec(host);
      if (!workspace || !key) return;
      if (file) {
        const fileHost = profile.FILE_HOST?.toLowerCase() || host;
        const regional =
          workspace[1] === "cn-beijing"
            ? "dashscope.aliyuncs.com"
            : "dashscope-intl.aliyuncs.com";
        if (fileHost !== host && fileHost !== regional) return;
        return `https://${fileHost}/api/v1/services/audio/asr/transcription`;
      }
      if (feature === "clip")
        return `https://${host}/api/v1/services/aigc/multimodal-generation/generation`;
      return `wss://${host}/api-ws/v1/inference`;
    }
    case "deepgram":
      if (feature === "clip" && key)
        return "https://api.deepgram.com/v1/listen";
      return;
    case "xfyun":
      if (
        streaming &&
        profile.APP_ID &&
        profile.ACCESS_KEY_ID &&
        profile.ACCESS_KEY_SECRET
      )
        return "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1";
      return;
    case "local":
      return file ? "local" : undefined;
    case "voxtral":
    case "worker": {
      if (
        !endpoint ||
        !/^(?:https?|wss?):\/\/[^/@]+/i.test(endpoint) ||
        /[\s?#@\\\p{Cc}]/u.test(endpoint) ||
        !URL.canParse(endpoint)
      )
        return;
      const url = new URL(endpoint);
      if (url.port === "0") return;
      if (provider === "voxtral") {
        if (
          streaming &&
          LOOPBACK.test(endpoint) &&
          ["ws:", "wss:"].includes(url.protocol)
        )
          return endpoint;
        return;
      }
      if (!file || !key) return;
      const privateHost =
        /^(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$|^\[f[cd][0-9a-f]{2}:/.test(
          url.hostname,
        );
      if (
        url.protocol === "https:" ||
        (url.protocol === "http:" && (LOOPBACK.test(endpoint) || privateHost))
      )
        return endpoint.replace(/\/+$/, "");
    }
  }
}

function localEngineSelection(config: DesktopProviderConfig | undefined) {
  const name = config?.provider?.trim();
  if (
    config?.mode !== "local" ||
    config.configured === false ||
    config.endpointUrl?.trim()
  )
    return;
  if (name && (name === "local" || LOCAL_ENGINES.includes(name))) return name;
}

function matchesSelection(
  config: DesktopProviderConfig | undefined,
  provider: string,
  destination: string,
): boolean {
  if (
    !config ||
    config.configured === false ||
    (config.mode !== "local" && config.mode !== "remote")
  )
    return false;
  const name = config.provider?.trim();
  const address = config.endpointUrl?.trim();
  if (provider === "local") return Boolean(localEngineSelection(config));
  if (config.mode === "local" && !LOOPBACK.test(destination)) return false;
  if (name && name !== provider) return false;
  if (!address) return name === provider;
  return (
    (provider === "worker" ? address.replace(/\/+$/, "") : address) ===
    destination
  );
}

/** Rebuild a minimal process-only snapshot. Renderer settings may narrow the
 * launch profiles, never supply an address, switch a key, or add a feature. */
export function buildManagedAsrEnv(
  base: NodeJS.ProcessEnv,
  options: ManagedBackendLocalDatabaseOptions,
): NodeJS.ProcessEnv {
  const env = isolatedChildEnv(base);
  const localOnly = options.desktopRuntimeMode === "local-only";
  if (localOnly) {
    const engine = localEngineSelection(
      options.providerSettings?.transcription,
    );
    if (engine !== "local")
      env.TRANSCRIPTION_LOCAL_ENGINE = engine ?? "disabled";
    const settings = options.providerSettings;
    if (
      ![settings?.transcription, settings?.realtime_caption].some(
        (config) => config?.mode === "local" || config?.mode === "remote",
      )
    )
      return env;
  }

  // Only a configured connected server owns its own launch routes. An
  // unconfigured Desktop has not yet selected either runtime.
  if (
    !localOnly &&
    options.desktopRuntimeMode !== "cloud" &&
    options.desktopRuntimeMode !== "self-hosted"
  )
    return env;
  const profiles = new Map<string, Profile>();
  for (const [name, value] of Object.entries(base)) {
    if (!name.startsWith("ASR_") || value === undefined) continue;
    const match = /^(ASR_[A-Z][A-Z0-9]*_)([A-Z][A-Z0-9_]*)$/.exec(name);
    if (!match) throw new Error("Use ASR_<NAME>_<FIELD> settings");
    const [, prefix, field] = match;
    const profile: Profile = profiles.get(prefix) ?? Object.create(null);
    if (/[\r\n\0]/.test(value)) throw new Error(`Invalid ${prefix}${field}`);
    profile[field] = value.trim();
    profiles.set(prefix, profile);
  }

  const assigned = new Set<string>();
  for (const [prefix, profile] of profiles) {
    const provider = profile.PROVIDER;
    const unassigned = !provider && !profile.FEATURES;
    if (!unassigned && !Object.hasOwn(PROFILE_FIELDS, provider))
      throw new Error(`Invalid ${prefix}PROVIDER`);
    const fields = unassigned
      ? Object.values(PROFILE_FIELDS).flat()
      : PROFILE_FIELDS[provider];
    for (const field of Object.keys(profile)) {
      if (
        field !== "PROVIDER" &&
        field !== "FEATURES" &&
        !fields.includes(field)
      )
        throw new Error(`Unsupported ${prefix}${field}`);
    }
    if (!profile.FEATURES) continue;
    const selected = [];
    for (const part of profile.FEATURES.split(",")) {
      const feature = part.trim();
      const caption = CAPTION_FEATURES.includes(feature);
      if (
        (!caption &&
          feature !== "clip" &&
          feature !== "podcast_transcription") ||
        assigned.has(feature)
      )
        throw new Error(`Invalid or duplicate assignment in ${prefix}FEATURES`);
      assigned.add(feature);
      const destination = profileDestination(profile, feature);
      if (!destination) continue;
      const domain = caption ? "realtime_caption" : "transcription";
      if (
        localOnly &&
        !matchesSelection(
          options.providerSettings?.[domain],
          provider,
          destination,
        )
      )
        continue;
      selected.push(feature);
    }
    if (!selected.length) continue;
    env[prefix + "PROVIDER"] = provider;
    env[prefix + "FEATURES"] = selected.join(",");
    for (const field of fields) {
      if (
        field === "REALTIME_MODEL" &&
        !selected.some((feature) => CAPTION_FEATURES.includes(feature))
      )
        continue;
      if (field === "CLIP_MODEL" && !selected.includes("clip")) continue;
      if (
        field.startsWith("FILE_") &&
        !selected.includes("podcast_transcription")
      )
        continue;
      if (profile[field] !== undefined) env[prefix + field] = profile[field];
    }
  }
  return env;
}
