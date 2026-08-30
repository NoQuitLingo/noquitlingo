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
  description = "This route has not been connected to the local backend data source yet. Local-Only mode keeps you in supported local surfaces instead of sending you to cloud login.",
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
  title: "This feature needs Cloud or a self-hosted server",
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
  description = "AI, voice, OCR, and transcription features are disabled in Local-Only mode until you configure a supported local or remote provider.",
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
  title: "Provider setup required",
  description,
});

const providerConfiguredAdapterPending = (
  description = "A provider is configured, but this feature still needs a local domain adapter before it can run in Local-Only mode.",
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
  title: "Local adapter not ready yet",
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
        "Local-Only podcast library reads saved feeds and supports OPML import/export through the local backend database. Search, RSS refresh, and new discovery remain available when the device has a network connection.",
    }),
  },
  {
    featureId: "podcast_feed_detail",
    match: isPrefix("/podcast/feed"),
    capability: localAvailable({
      description:
        "Local-Only podcast feed detail reads saved feed and episode metadata from the local backend database. RSS refresh remains available when the device has a network connection.",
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
      "Podcast search, preview, and new subscription discovery run through the local backend, but need an internet connection for iTunes and RSS feeds. Imported OPML feeds, local playlists, favorites, and downloaded episodes remain usable without network.",
    ),
  },
  {
    featureId: "content_review",
    match: isExact("/review"),
    capability: localAvailable({
      description:
        "Local-Only review workspace reads and writes local backend sentence review plus Reading content review queues. Podcast content review still needs the local player/transcript adapter before it is enabled.",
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
      "Voice practice, voice labs, and realtime demos are disabled in Local-Only mode until a supported AI, voice, or realtime caption provider is configured.",
      ["ai", "voice", "realtime_caption"],
    ),
    providerConfiguredCapability: providerConfiguredAdapterPending(
      "A local or remote provider is configured, but voice practice still uses remote API route contracts. Add the voice domain adapter before enabling this route in Local-Only mode.",
    ),
  },
  {
    featureId: "source_library",
    match: isExact("/sources"),
    capability: localAvailable({
      description:
        "Local-Only source library shows imported local reading items and local podcast feeds through the local content API. It can import local text content and queue metadata mutations; cloud/self-hosted catalogs and discovery remain unavailable.",
    }),
  },
  {
    featureId: "pdf_visual_reading",
    match: (pathname) =>
      isPrefix("/pdf")(pathname) || isPrefix("/mobile-pdf")(pathname),
    capability: requiresCloudOrSelfHosted(
      "PDF and visual reading still need local file, asset, and OCR/provider adapters before this route is enabled in Local-Only mode. Highlight annotations already use the shared local annotation contract.",
    ),
  },
  {
    featureId: "audiobook",
    match: isPrefix("/audiobook"),
    capability: requiresCloudOrSelfHosted(
      "Audiobook routes still depend on the remote content catalog. Local audiobook playback needs the shared local content bundle adapter before it is enabled here.",
    ),
  },
  {
    featureId: "comic",
    match: isPrefix("/comic"),
    capability: requiresCloudOrSelfHosted(
      "Comic routes still depend on the remote content catalog and asset resolver. Local comic support needs the local bundle and asset contract before it is enabled here.",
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
        "Local-Only podcast intensive listening reads local episode bundles, persists playback/session progress through the local backend, and uses local transcript artifacts when present. Generating new transcripts remains gated by the configured transcription provider.",
    }),
    providerConfiguredCapability: localAvailable({
      providerDomains: ["transcription"],
      description:
        "Local-Only podcast intensive listening can use the configured transcription provider for transcript generation while keeping playback/session state in the local backend.",
    }),
  },
  {
    featureId: "unified_player",
    match: isPrefix("/player"),
    capability: requiresCloudOrSelfHosted(
      "The unified player still needs a local content/player adapter for this source before it can run in Local-Only mode.",
    ),
  },
  {
    featureId: "analytics",
    match: isExact("/performance"),
    capability: localAvailable({
      canWrite: false,
      canQueueMutation: false,
      description:
        "Local-Only Stats reads learning activity, review, podcast, and content progress aggregates from the local backend database.",
    }),
  },
  {
    featureId: "debug",
    match: isPrefix("/debug"),
    capability: requiresCloudOrSelfHosted(
      "Debug tools are not part of the Local-Only user surface unless the specific tool declares a local capability.",
    ),
  },
  {
    featureId: "sentence_study",
    match: isExact("/sentence-study"),
    capability: localAvailable({
      description:
        "Local-Only Sentence Study reads local content, stores sentence progress, queues learning records, and can seed local review items. AI overview, simplification, explanations, and collocation detection remain gated by the configured provider contract.",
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
