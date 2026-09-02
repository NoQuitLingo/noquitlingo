import type {
  DesktopProviderDomain,
  DesktopSettingsSnapshot,
} from "./desktopBridge";
import {
  getDesktopProviderRuntimeCapabilities,
  type DesktopProviderRuntimeCapability,
} from "./providerCapabilities";

export type RuntimeDataSource =
  "remote-api" | "desktop-local" | "cached-local" | "unavailable";

export type FeatureCapabilityState =
  | "available_local"
  | "available_cached"
  | "queued_local"
  | "requires_network"
  | "requires_cloud_or_self_hosted"
  | "requires_provider_setup"
  | "not_supported_yet";

export type CapabilityReason =
  | "local-profile-required"
  | "network-required"
  | "cloud-account-required"
  | "provider-required"
  | "not-implemented";

export interface FeatureCapability {
  featureId: string;
  state: FeatureCapabilityState;
  dataSource: RuntimeDataSource;
  canRead: boolean;
  canWrite: boolean;
  canQueueMutation: boolean;
  requiresNetwork: boolean;
  requiresCloudAuth: boolean;
  requiresConfiguredProvider: boolean;
  supportsMobileContract: boolean;
  providerDomains?: DesktopProviderDomain[];
  providerStatus?: DesktopProviderRuntimeCapability[];
  reason?: CapabilityReason;
  title?: string;
  description?: string;
}

type RouteCapabilityRule = {
  featureId: string;
  match: (pathname: string) => boolean;
  capability: Omit<FeatureCapability, "featureId">;
  providerDomains?: DesktopProviderDomain[];
  providerConfiguredCapability?: Omit<FeatureCapability, "featureId">;
};

const localAvailable = (
  overrides: Partial<Omit<FeatureCapability, "featureId">> = {},
): Omit<FeatureCapability, "featureId"> => ({
  state: "available_local",
  dataSource: "desktop-local",
  canRead: true,
  canWrite: true,
  canQueueMutation: true,
  requiresNetwork: false,
  requiresCloudAuth: false,
  requiresConfiguredProvider: false,
  supportsMobileContract: true,
  ...overrides,
});

const requiresCloudOrSelfHosted = (
  description = "This feature isn't available with device-only storage yet. Connect to LumoraLingo Cloud or a self-hosted server to continue.",
): Omit<FeatureCapability, "featureId"> => ({
  state: "requires_cloud_or_self_hosted",
  dataSource: "unavailable",
  canRead: false,
  canWrite: false,
  canQueueMutation: false,
  requiresNetwork: true,
  requiresCloudAuth: true,
  requiresConfiguredProvider: false,
  supportsMobileContract: true,
  reason: "cloud-account-required",
  title: "Connect to a server to use this feature",
  description,
});

const networkBackedLocalAvailable = (
  description: string,
): Omit<FeatureCapability, "featureId"> =>
  localAvailable({
    canQueueMutation: false,
    requiresNetwork: true,
    reason: "network-required",
    description,
  });

const requiresProviderSetup = (
  description = "Set up the required AI, speech, image-reading, or transcription service in Desktop Settings to use this feature.",
  providerDomains: DesktopProviderDomain[] = [],
): Omit<FeatureCapability, "featureId"> => ({
  state: "requires_provider_setup",
  dataSource: "unavailable",
  canRead: false,
  canWrite: false,
  canQueueMutation: false,
  requiresNetwork: false,
  requiresCloudAuth: false,
  requiresConfiguredProvider: true,
  supportsMobileContract: true,
  providerDomains,
  reason: "provider-required",
  title: "Service setup required",
  description,
});

const providerConfiguredAdapterPending = (
  description = "This feature isn't available with device-only storage yet, even though its service is configured.",
): Omit<FeatureCapability, "featureId"> => ({
  state: "not_supported_yet",
  dataSource: "unavailable",
  canRead: false,
  canWrite: false,
  canQueueMutation: false,
  requiresNetwork: false,
  requiresCloudAuth: false,
  requiresConfiguredProvider: false,
  supportsMobileContract: true,
  reason: "not-implemented",
  title: "Not available in device-only mode",
  description,
});

const isExact = (target: string) => (pathname: string) => pathname === target;
const isPrefix = (target: string) => (pathname: string) =>
  pathname === target || pathname.startsWith(`${target}/`);

const LOCAL_ONLY_ROUTE_RULES: RouteCapabilityRule[] = [
  {
    featureId: "app_shell",
    match: isExact("/nav"),
    capability: localAvailable({ canWrite: false, canQueueMutation: false }),
  },
  {
    featureId: "settings",
    match: isExact("/settings"),
    capability: localAvailable(),
  },
  {
    featureId: "reading",
    match: isExact("/reading"),
    capability: localAvailable(),
  },
  {
    featureId: "sentence_review",
    match: isExact("/review/sentences"),
    capability: localAvailable(),
  },
  {
    featureId: "vocabulary",
    match: isExact("/weak-points"),
    capability: localAvailable(),
  },
  {
    featureId: "podcast_library",
    match: isExact("/podcast"),
    capability: localAvailable({
      description:
        "Saved subscriptions and subscription list imports and exports work on this device. Searching for new podcasts and refreshing subscriptions needs an internet connection.",
    }),
  },
  {
    featureId: "podcast_feed_detail",
    match: isPrefix("/podcast/feed"),
    capability: localAvailable({
      description:
        "Saved podcast and episode details work on this device. Refreshing a subscription needs an internet connection.",
    }),
  },
  {
    featureId: "podcast_playback",
    match: isExact("/podcast/downloads"),
    capability: localAvailable(),
  },
  {
    featureId: "podcast_favorites",
    match: isExact("/podcast/favorites"),
    capability: localAvailable(),
  },
  {
    featureId: "podcast_playlists",
    match: (pathname) =>
      pathname === "/podcast/playlists" ||
      pathname.startsWith("/podcast/playlist/"),
    capability: localAvailable(),
  },
  {
    featureId: "podcast_discovery",
    match: isExact("/podcast/search"),
    capability: networkBackedLocalAvailable(
      "Searching for and previewing new podcasts needs an internet connection. Imported subscriptions, playlists, favorites, and downloads remain available offline.",
    ),
  },
  {
    featureId: "content_review",
    match: isExact("/review"),
    capability: localAvailable({
      description:
        "Sentence and Reading reviews are stored on this device. Podcast review isn't available with device-only storage yet.",
    }),
  },
  {
    featureId: "voice_practice",
    match: (pathname) =>
      pathname === "/voice" ||
      pathname === "/debug/voice-lab" ||
      pathname === "/debug/voxtral-realtime" ||
      pathname === "/debug/practice" ||
      pathname === "/aui-stream-demo",
    providerDomains: ["ai", "voice", "realtime_caption"],
    capability: requiresProviderSetup(
      "Voice practice needs AI, speech, or live-caption services to be set up in Desktop Settings.",
      ["ai", "voice", "realtime_caption"],
    ),
    providerConfiguredCapability: providerConfiguredAdapterPending(
      "Voice practice isn't available with device-only storage yet, even after voice services are set up.",
    ),
  },
  {
    featureId: "source_library",
    match: isExact("/sources"),
    capability: localAvailable({
      description:
        "Imported reading content and podcast subscriptions are available on this device. Online catalogs and discovery need a server connection.",
    }),
  },
  {
    featureId: "pdf_visual_reading",
    match: (pathname) =>
      isPrefix("/pdf")(pathname) || isPrefix("/mobile-pdf")(pathname),
    capability: requiresCloudOrSelfHosted(
      "PDF and visual reading aren't available with device-only storage yet. Connect to LumoraLingo Cloud or a self-hosted server to continue.",
    ),
  },
  {
    featureId: "audiobook",
    match: isPrefix("/audiobook"),
    capability: requiresCloudOrSelfHosted(
      "Audiobooks aren't available with device-only storage yet. Connect to LumoraLingo Cloud or a self-hosted server to continue.",
    ),
  },
  {
    featureId: "comic",
    match: isPrefix("/comic"),
    capability: requiresCloudOrSelfHosted(
      "Comics aren't available with device-only storage yet. Connect to LumoraLingo Cloud or a self-hosted server to continue.",
    ),
  },
  {
    featureId: "podcast_intensive_listening",
    match: (pathname) =>
      pathname.startsWith("/player/podcast/") ||
      pathname.startsWith("/review/podcast/") ||
      pathname === "/review/podcast-clips",
    providerDomains: ["transcription"],
    capability: localAvailable({
      providerDomains: ["transcription"],
      description:
        "Saved episodes, listening progress, and existing transcripts remain on this device. Creating a new transcript needs a transcription service.",
    }),
    providerConfiguredCapability: localAvailable({
      providerDomains: ["transcription"],
      description:
        "Podcast listening, progress, and transcript creation are available with your configured transcription service.",
    }),
  },
  {
    featureId: "unified_player",
    match: isPrefix("/player"),
    capability: requiresCloudOrSelfHosted(
      "This content source isn't available with device-only storage yet. Connect to LumoraLingo Cloud or a self-hosted server to continue.",
    ),
  },
  {
    featureId: "analytics",
    match: isExact("/performance"),
    capability: localAvailable({
      canWrite: false,
      canQueueMutation: false,
      description:
        "Stats are calculated from learning activity, reviews, podcasts, and content progress stored on this device.",
    }),
  },
  {
    featureId: "debug",
    match: isPrefix("/debug"),
    capability: requiresCloudOrSelfHosted(
      "This debug tool isn't available with device-only storage.",
    ),
  },
  {
    featureId: "sentence_study",
    match: isExact("/sentence-study"),
    capability: localAvailable({
      description:
        "Sentence Study content, progress, and reviews are stored on this device. AI explanations and collocation help require an AI service configured in Settings.",
    }),
  },
];

export const DEFAULT_LOCAL_ONLY_CAPABILITY: FeatureCapability = {
  featureId: "unknown",
  ...requiresCloudOrSelfHosted(),
};

export type LocalOnlyCapabilityOptions = {
  settings?:
    (Partial<DesktopSettingsSnapshot> & Record<string, unknown>) | null;
};

export function getLocalOnlyRouteCapability(
  pathname: string,
  options: LocalOnlyCapabilityOptions = {},
): FeatureCapability {
  const normalized = pathname || "/nav";
  const rule = LOCAL_ONLY_ROUTE_RULES.find((candidate) =>
    candidate.match(normalized),
  );
  if (!rule) {
    return DEFAULT_LOCAL_ONLY_CAPABILITY;
  }
  const providerStatus = rule.providerDomains?.length
    ? getDesktopProviderRuntimeCapabilities(
        options.settings,
        rule.providerDomains,
      )
    : undefined;
  if (
    providerStatus?.length &&
    rule.providerConfiguredCapability &&
    providerStatus.some((status) => status.configured)
  ) {
    return {
      featureId: rule.featureId,
      ...rule.providerConfiguredCapability,
      providerDomains: rule.providerDomains,
      providerStatus,
    };
  }
  return {
    featureId: rule.featureId,
    ...rule.capability,
    providerDomains: rule.providerDomains || rule.capability.providerDomains,
    providerStatus,
  };
}

export function canUseLocalOnlyRoute(
  pathname: string,
  options: LocalOnlyCapabilityOptions = {},
): boolean {
  const capability = getLocalOnlyRouteCapability(pathname, options);
  return (
    capability.canRead || capability.canWrite || capability.canQueueMutation
  );
}
