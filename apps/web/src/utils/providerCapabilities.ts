import type {
  DesktopProviderConfig,
  DesktopProviderDomain,
  DesktopProviderMode,
  DesktopProviderSettings,
  DesktopSettingsSnapshot,
} from "./desktopBridge";

export const PROVIDER_DOMAINS: DesktopProviderDomain[] = [
  "ai",
  "voice",
  "ocr",
  "transcription",
  "realtime_caption",
];

export const PROVIDER_MODES: DesktopProviderMode[] = [
  "disabled",
  "local",
  "remote",
];

type ProviderSettingsSource =
  Partial<DesktopSettingsSnapshot> &
  Record<string, unknown> & {
    providerSettings?: DesktopProviderSettings | null;
  };

export type DesktopProviderRuntimeCapability = {
  domain: DesktopProviderDomain;
  mode: DesktopProviderMode;
  configured: boolean;
  provider: string;
  endpointUrl: string;
  requiresNetwork: boolean;
  sendsContentOffDevice: boolean;
};

function hasConfiguredText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeProviderMode(value: unknown): DesktopProviderMode {
  return typeof value === "string" &&
    PROVIDER_MODES.includes(value as DesktopProviderMode)
    ? (value as DesktopProviderMode)
    : "disabled";
}

export function isProviderConfigConfigured(
  config: DesktopProviderConfig | null | undefined,
): boolean {
  if (!config || config.mode === "disabled") {
    return false;
  }

  return (
    config.configured === true ||
    hasConfiguredText(config.provider) ||
    hasConfiguredText(config.endpointUrl)
  );
}

export function isDesktopProviderConfigured(
  settings: ProviderSettingsSource | null | undefined,
  domain: DesktopProviderDomain,
): boolean {
  if (!settings) {
    return false;
  }

  if (isProviderConfigConfigured(settings.providerSettings?.[domain])) {
    return true;
  }

  if (domain === "transcription") {
    return hasConfiguredText(settings.transcriptionRemoteUrl);
  }

  if (domain === "realtime_caption") {
    const provider = settings.realtimeCaptionProvider;
    const providerName =
      typeof provider === "string" ? provider.trim().toLowerCase() : "";
    return (
      hasConfiguredText(settings.realtimeCaptionWsUrl) ||
      (providerName !== "" && providerName !== "backend_default")
    );
  }

  return false;
}

export function isAnyDesktopProviderConfigured(
  settings: ProviderSettingsSource | null | undefined,
  domains: DesktopProviderDomain[],
): boolean {
  return domains.some((domain) => isDesktopProviderConfigured(settings, domain));
}

export function getDesktopProviderRuntimeCapability(
  settings: ProviderSettingsSource | null | undefined,
  domain: DesktopProviderDomain,
): DesktopProviderRuntimeCapability {
  const explicitConfig = settings?.providerSettings?.[domain];
  let mode = normalizeProviderMode(explicitConfig?.mode);
  let provider = readText(explicitConfig?.provider);
  let endpointUrl = readText(explicitConfig?.endpointUrl);
  let configured = isProviderConfigConfigured(explicitConfig);

  if (!configured && settings) {
    if (domain === "transcription" && hasConfiguredText(settings.transcriptionRemoteUrl)) {
      mode = "remote";
      provider = provider || "legacy_transcription";
      endpointUrl = readText(settings.transcriptionRemoteUrl);
      configured = true;
    } else if (domain === "realtime_caption") {
      const legacyProvider = readText(settings.realtimeCaptionProvider);
      const legacyWsUrl = readText(settings.realtimeCaptionWsUrl);
      if (
        hasConfiguredText(legacyWsUrl) ||
        (legacyProvider && legacyProvider.toLowerCase() !== "backend_default")
      ) {
        mode = "remote";
        provider = legacyProvider || "legacy_realtime_caption";
        endpointUrl = legacyWsUrl;
        configured = true;
      }
    }
  }

  return {
    domain,
    mode,
    configured,
    provider,
    endpointUrl,
    requiresNetwork: configured && mode === "remote",
    sendsContentOffDevice: configured && mode === "remote",
  };
}

export function getDesktopProviderRuntimeCapabilities(
  settings: ProviderSettingsSource | null | undefined,
  domains: DesktopProviderDomain[] = PROVIDER_DOMAINS,
): DesktopProviderRuntimeCapability[] {
  return domains.map((domain) =>
    getDesktopProviderRuntimeCapability(settings, domain),
  );
}

export function getConfiguredDesktopProviderDomains(
  settings: ProviderSettingsSource | null | undefined,
): DesktopProviderDomain[] {
  return PROVIDER_DOMAINS.filter((domain) =>
    isDesktopProviderConfigured(settings, domain),
  );
}
