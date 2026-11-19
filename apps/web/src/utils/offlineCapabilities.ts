import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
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
  titleDescriptor?: MessageDescriptor;
  descriptionDescriptor?: MessageDescriptor;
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
  descriptionDescriptor: MessageDescriptor = describeMessage(
    "desktop:offline.defaultDescription",
  ),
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
  titleDescriptor: describeMessage("desktop:offline.defaultTitle"),
  descriptionDescriptor,
});

const networkBackedLocalAvailable = (
  descriptionDescriptor: MessageDescriptor,
): Omit<FeatureCapability, "featureId"> =>
  localAvailable({
    canQueueMutation: false,
    requiresNetwork: true,
    reason: "network-required",
    descriptionDescriptor,
  });

const requiresProviderSetup = (
  descriptionDescriptor: MessageDescriptor = describeMessage(
    "desktop:offline.setupDescription",
  ),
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
  titleDescriptor: describeMessage("desktop:offline.setupTitle"),
  descriptionDescriptor,
});

const providerConfiguredAdapterPending = (
  descriptionDescriptor: MessageDescriptor = describeMessage(
    "desktop:offline.pendingDescription",
  ),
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
  titleDescriptor: describeMessage("desktop:offline.pendingTitle"),
  descriptionDescriptor,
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
    featureId: "settings_about",
    match: isExact("/settings/about"),
    capability: localAvailable({ canWrite: false, canQueueMutation: false }),
  },
  {
    featureId: "settings_whats_new",
    match: isExact("/settings/whats-new"),
    capability: localAvailable({ canWrite: false, canQueueMutation: false }),
  },
  {
    featureId: "settings_open_source_licenses",
    match: isExact("/settings/open-source-licenses"),
    capability: localAvailable({ canWrite: false, canQueueMutation: false }),
  },
  {
    featureId: "reading",
    match: isExact("/reading"),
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
      descriptionDescriptor: describeMessage(
        "desktop:offline.routes.podcastLibrary",
      ),
    }),
  },
  {
    featureId: "podcast_feed_detail",
    match: isPrefix("/podcast/feed"),
    capability: localAvailable({
      descriptionDescriptor: describeMessage(
        "desktop:offline.routes.podcastFeed",
      ),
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
      describeMessage("desktop:offline.routes.podcastDiscovery"),
    ),
  },
  {
    featureId: "content_review",
    match: (pathname) =>
      pathname === "/review" || pathname === "/review/chapter",
    capability: localAvailable({
      descriptionDescriptor: describeMessage("desktop:offline.routes.reviews"),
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
      describeMessage("desktop:offline.routes.voiceSetup"),
      ["ai", "voice", "realtime_caption"],
    ),
    providerConfiguredCapability: providerConfiguredAdapterPending(
      describeMessage("desktop:offline.routes.voicePending"),
    ),
  },
  {
    featureId: "source_library",
    match: isExact("/library"),
    capability: localAvailable({
      descriptionDescriptor: describeMessage(
        "desktop:offline.routes.sourceLibrary",
      ),
    }),
  },
  {
    featureId: "pdf_visual_reading",
    match: (pathname) =>
      isPrefix("/pdf")(pathname) || isPrefix("/mobile-pdf")(pathname),
    capability: requiresCloudOrSelfHosted(
      describeMessage("desktop:offline.routes.pdf"),
    ),
  },
  {
    featureId: "audiobook",
    match: isPrefix("/audiobook"),
    capability: requiresCloudOrSelfHosted(
      describeMessage("desktop:offline.routes.audiobook"),
    ),
  },
  {
    featureId: "comic",
    match: isPrefix("/comic"),
    capability: requiresCloudOrSelfHosted(
      describeMessage("desktop:offline.routes.comic"),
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
      descriptionDescriptor: describeMessage(
        "desktop:offline.routes.podcastTranscript",
      ),
    }),
    providerConfiguredCapability: localAvailable({
      providerDomains: ["transcription"],
      descriptionDescriptor: describeMessage(
        "desktop:offline.routes.podcastTranscriptConfigured",
      ),
    }),
  },
  {
    featureId: "unified_player",
    match: isPrefix("/player"),
    capability: requiresCloudOrSelfHosted(
      describeMessage("desktop:offline.routes.contentSource"),
    ),
  },
  {
    featureId: "analytics",
    match: isExact("/performance"),
    capability: localAvailable({
      canWrite: false,
      canQueueMutation: false,
      descriptionDescriptor: describeMessage(
        "desktop:offline.routes.analytics",
      ),
    }),
  },
  {
    featureId: "debug",
    match: isPrefix("/debug"),
    capability: requiresCloudOrSelfHosted(
      describeMessage("desktop:offline.routes.debug"),
    ),
  },
  {
    featureId: "sentence_study",
    match: isExact("/sentence-study"),
    capability: localAvailable({
      descriptionDescriptor: describeMessage(
        "desktop:offline.routes.sentenceStudy",
      ),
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
