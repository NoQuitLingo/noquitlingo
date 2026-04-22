import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  authService,
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronDown,
  Check,
  Download,
  Trash2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  BookOpen,
  Headphones,
  Radio,
  MoreHorizontal,
} from "lucide-react-native";
import PodcastSourceLibraryPanel from "../src/features/sources/PodcastSourceLibraryPanel";
import { buildSourceLibraryCacheScope } from "../src/features/sources/sourceLibraryCacheScope";
import { buildSourceCoverImageSource } from "../src/features/sources/sourceCoverImage";
import { resolveSourceCoverUrl } from "../src/features/sources/sourceCoverUrl";
import {
  shouldIncludeSubscriptionInLibrary,
  isBuiltinLocalSource,
} from "../src/features/sources/sourceLibraryVisibility";
import { useDiscoverSourceMetrics } from "../src/features/sources/useDiscoverSourceMetrics";
import { readMobileAccountRegistry } from "../src/lib/platform-init";
import { mobileRoutes } from "../src/navigation/routes";
import { mapBackendRouteToMobile } from "../src/utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../src/utils/analyticsTracker";

type SourceTab = "discover" | "library";
type DiscoverSourceFilter = "all" | "reading" | "podcast" | "audiobook";

type PodcastSourceDetail = {
  rss_url?: string;
  website_url?: string;
  author?: string;
  category?: string;
};

const DISCOVER_FILTERS: Array<{
  id: DiscoverSourceFilter;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "reading", label: "Reading" },
  { id: "podcast", label: "Podcast" },
  { id: "audiobook", label: "Audiobook" },
];

const parseSourceFilter = (value?: string): DiscoverSourceFilter => {
  if (value === "reading" || value === "podcast" || value === "audiobook") {
    return value;
  }
  return "all";
};

const parseSourceTab = (value?: string): SourceTab =>
  value === "discover" ? "discover" : "library";

const statusRank = (status: string) => {
  switch (status) {
    case "downloading":
      return 6;
    case "queued":
      return 5;
    case "completed":
      return 4;
    case "missing":
      return 3;
    case "failed":
      return 2;
    case "deleted":
      return 1;
    default:
      return 0;
  }
};

const getDownloadTone = (status: string) => {
  if (status === "completed") return "text-accent-primary";
  if (status === "downloading" || status === "queued")
    return "text-accent-info";
  if (status === "failed" || status === "missing") return "text-accent-danger";
  return "text-text-muted";
};

const getSubscriptionLabel = (sub: SourceSubscriptionItem) => {
  if (isBuiltinLocalSource(sub.source_id)) {
    return `${sub.title} (local)`;
  }
  return sub.title;
};

const formatSourceTypeLabel = (sourceType?: string) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "podcast") return "Podcast";
  if (sourceType === "audiobook") return "Audiobook";
  return "Source";
};

const formatModeLabel = (mode: string) => {
  switch (mode) {
    case "reading":
      return "Reading";
    case "sentence_study":
      return "Sentence Study";
    case "podcast_normal":
      return "Normal";
    case "podcast_intensive":
      return "Intensive";
    case "audiobook_casual":
      return "Casual";
    case "audiobook_timeline":
      return "Timeline";
    default:
      return mode.replace(/_/g, " ");
  }
};

const getModeIcon = (mode: string) => {
  if (mode.startsWith("podcast")) return Radio;
  if (mode.startsWith("audiobook")) return Headphones;
  return BookOpen;
};

const getCapabilityRank = (capability: string) => {
  if (capability === "native") return 2;
  if (capability === "derivable") return 1;
  return 0;
};

const GRID_HORIZONTAL_LINES = [56, 144, 232, 320, 408, 496, 584, 672];
const GRID_VERTICAL_LINES = [28, 96, 164, 232, 300, 368];

const getPreferredDownloadMode = (
  item: SourceDownloadItem | SourceShelfItem,
  sourceType?: string,
) => {
  const capabilities =
    "mode_capabilities" in item ? item.mode_capabilities : {};
  const capabilityEntries = Object.entries(capabilities ?? {});
  const supportedModes = capabilityEntries
    .filter(([, capability]) => capability !== "unsupported")
    .map(([mode]) => mode);

  if (sourceType === "podcast") {
    return supportedModes.includes("podcast_normal")
      ? "podcast_normal"
      : supportedModes.includes("podcast_intensive")
        ? "podcast_intensive"
        : undefined;
  }

  if (sourceType === "audiobook") {
    return supportedModes.includes("audiobook_casual")
      ? "audiobook_casual"
      : supportedModes.includes("audiobook_timeline")
        ? "audiobook_timeline"
        : undefined;
  }

  return undefined;
};

const getBookTone = (seed: string) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tones = [
    { cover: "#8B5E34", spine: "#5A3D22", text: "#F7F3EB" },
    { cover: "#3A678D", spine: "#274660", text: "#F2F7FC" },
    { cover: "#2E7468", spine: "#1E4D44", text: "#EEF8F6" },
    { cover: "#7B4C8A", spine: "#54335E", text: "#F6F0FA" },
    { cover: "#6D4E3D", spine: "#473227", text: "#F9F2EB" },
  ];
  return tones[n % tones.length];
};

const getBookMonogram = (title: string) => {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "BK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
};

const formatShelfItemTime = (
  item: SourceShelfItem,
  download: SourceDownloadItem | null,
) => {
  const value =
    download?.updated_at ||
    download?.created_at ||
    item.published_at ||
    item.updated_at;
  if (!value) {
    return "No local timestamp";
  }
  const ts = new Date(value);
  if (Number.isNaN(ts.getTime())) {
    return "No local timestamp";
  }
  return ts.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

const styles = StyleSheet.create({
  pageShell: {
    flex: 1,
    backgroundColor: "#f6f7f9",
  },
  backgroundGradientTop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#f8fafc",
  },
  backgroundGradientMiddle: {
    position: "absolute",
    left: 0,
    right: 0,
    top: "25%",
    bottom: 0,
    backgroundColor: "rgba(245, 247, 250, 0.92)",
  },
  backgroundOrbPrimary: {
    position: "absolute",
    top: -140,
    left: -70,
    width: 340,
    height: 340,
    borderRadius: 999,
    backgroundColor: "rgba(28, 28, 30, 0.08)",
  },
  backgroundOrbSecondary: {
    position: "absolute",
    bottom: -210,
    right: -100,
    width: 420,
    height: 420,
    borderRadius: 999,
    backgroundColor: "rgba(79, 70, 229, 0.08)",
  },
  gridOverlay: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.35,
  },
  gridLineHorizontal: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: "rgba(181, 188, 199, 0.22)",
  },
  gridLineVertical: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: "rgba(181, 188, 199, 0.22)",
  },
  foregroundLayer: {
    flex: 1,
  },
  glassCard: {
    backgroundColor: "rgba(249, 250, 251, 0.96)",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "#e8ebf0",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.1,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 5,
  },
  elevatedGlassCard: {
    backgroundColor: "rgba(252, 252, 253, 0.98)",
    borderRadius: 28,
    borderWidth: 1,
    borderColor: "#e8ebf0",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.12,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 12 },
    elevation: 6,
  },
  primaryButtonDisabled: {
    opacity: 0.5,
  },
  tabRail: {
    backgroundColor: "rgba(248, 250, 252, 0.9)",
    borderColor: "#dfe4ec",
    borderRadius: 999,
    borderWidth: 1,
    padding: 4,
  },
  tabPillActive: {
    borderRadius: 999,
    backgroundColor: "#1b1f24",
  },
  tabPillInactive: {
    borderRadius: 999,
    backgroundColor: "transparent",
  },
  searchInputShell: {
    backgroundColor: "rgba(245, 247, 250, 0.96)",
    borderRadius: 16,
    borderColor: "#dde1e7",
    borderWidth: 1,
  },
  neutralBorderSurface: {
    borderColor: "#dde1e7",
    backgroundColor: "#ffffff",
    borderWidth: 1,
  },
  statsPill: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#e0e5ec",
    backgroundColor: "rgba(246, 247, 249, 0.92)",
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  queryPill: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(28, 28, 30, 0.16)",
    backgroundColor: "rgba(28, 28, 30, 0.08)",
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  discoverFilterActive: {
    borderColor: "#1c1c1e",
    backgroundColor: "#1c1c1e",
  },
  discoverFilterInactive: {
    borderColor: "#dde1e7",
    backgroundColor: "#f9fafb",
  },
  discoverDeckCard: {
    borderColor: "rgba(221, 225, 231, 0.9)",
    backgroundColor: "rgba(252, 252, 253, 0.98)",
    borderRadius: 24,
    borderWidth: 1,
    shadowColor: "#1b1f24",
    shadowOpacity: 0.1,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
    overflow: "hidden",
  },
  discoverCardGlow: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    height: 112,
  },
  discoverSourceBadge: {
    borderColor: "#dde1e7",
    backgroundColor: "rgba(249, 250, 251, 0.9)",
  },
  subtleBadge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  coverStackFrame: {
    height: 108,
    width: 260,
    alignSelf: "center",
    position: "relative",
  },
  coverStackCard: {
    position: "absolute",
    overflow: "hidden",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(248, 250, 252, 0.75)",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  coverStackOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(27, 31, 36, 0.12)",
  },
  coverMediaFill: {
    width: "100%",
    height: "100%",
  },
  selectorButton: {
    borderColor: "#dde1e7",
    backgroundColor: "rgba(245, 247, 250, 0.96)",
    borderWidth: 1,
    borderRadius: 16,
  },
  selectorMenu: {
    borderColor: "#dde1e7",
    backgroundColor: "rgba(252, 252, 253, 0.98)",
    borderWidth: 1,
    borderRadius: 18,
    shadowColor: "#1b1f24",
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
  },
  selectorMenuItemActive: {
    borderColor: "rgba(28, 28, 30, 0.18)",
    backgroundColor: "rgba(28, 28, 30, 0.08)",
  },
  selectorMenuItemInactive: {
    borderColor: "transparent",
    backgroundColor: "transparent",
  },
  refreshButton: {
    borderColor: "rgba(28, 28, 30, 0.35)",
    backgroundColor: "#1b1f24",
  },
  libraryRefreshButton: {
    minHeight: 40,
    justifyContent: "center",
  },
  libraryBackgroundBadge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#dde1e7",
    backgroundColor: "rgba(249, 250, 251, 0.9)",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  libraryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  libraryGridCell: {
    width: "48.2%",
    marginBottom: 16,
  },
  libraryGridCellRaised: {
    zIndex: 40,
    elevation: 10,
  },
  libraryItemShell: {
    backgroundColor: "rgba(249, 250, 251, 0.97)",
    borderColor: "#e8ebf0",
    borderRadius: 24,
    borderWidth: 1,
    shadowColor: "#1b1f24",
    shadowOpacity: 0.1,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 10 },
    elevation: 5,
    overflow: "visible",
  },
  libraryItemCover: {
    borderColor: "rgba(221, 225, 231, 0.86)",
    width: "100%",
    aspectRatio: 2 / 3,
    position: "relative",
  },
  libraryCoverFallbackPanel: {
    borderColor: "rgba(255, 255, 255, 0.28)",
    backgroundColor: "rgba(249, 250, 251, 0.78)",
  },
  libraryStatusBadge: {
    borderColor: "rgba(248, 250, 252, 0.8)",
    backgroundColor: "rgba(249, 250, 251, 0.92)",
  },
  libraryCoverButtonRow: {
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 30,
    flexDirection: "row",
    alignItems: "center",
  },
  libraryMenuButton: {
    height: 34,
    width: 34,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(27, 31, 36, 0.66)",
    borderColor: "rgba(248, 250, 252, 0.32)",
    marginLeft: 6,
  },
  libraryDownloadMenu: {
    position: "absolute",
    right: 0,
    top: 42,
    zIndex: 50,
    width: 176,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "#e8ebf0",
    backgroundColor: "rgba(252, 252, 253, 0.98)",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.14,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 10 },
    elevation: 8,
  },
  libraryDownloadMenuItem: {
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  modeChipNative: {
    borderColor: "rgba(28, 28, 30, 0.18)",
    backgroundColor: "rgba(28, 28, 30, 0.08)",
  },
  modeChipFallback: {
    borderColor: "#dde1e7",
    backgroundColor: "rgba(249, 250, 251, 0.9)",
  },
  subtlePrimaryChip: {
    borderColor: "rgba(28, 28, 30, 0.2)",
    backgroundColor: "rgba(28, 28, 30, 0.1)",
  },
  subtleWarningChip: {
    borderColor: "rgba(178, 106, 0, 0.5)",
    backgroundColor: "rgba(178, 106, 0, 0.12)",
  },
  subtleWarningText: {
    color: "#b26a00",
  },
  subtleMutedText: {
    color: "#6b7280",
  },
  primaryGhostButton: {
    borderColor: "rgba(28, 28, 30, 0.5)",
    backgroundColor: "rgba(28, 28, 30, 0.1)",
  },
  coverActionButton: {
    height: 34,
    width: 34,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(27, 31, 36, 0.66)",
    borderColor: "rgba(248, 250, 252, 0.32)",
  },
  coverActionButtonCompleted: {
    backgroundColor: "rgba(249, 250, 251, 0.9)",
    borderColor: "rgba(34, 197, 94, 0.4)",
  },
  coverActionButtonBusy: {
    backgroundColor: "rgba(79, 70, 229, 0.18)",
    borderColor: "rgba(79, 70, 229, 0.38)",
  },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: "rgba(27, 31, 36, 0.12)",
  },
  progressFill: {
    height: 6,
    borderRadius: 999,
    backgroundColor: "#1b1f24",
  },
  emptyCard: {
    borderRadius: 24,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "#d7dee7",
    backgroundColor: "rgba(249, 250, 251, 0.84)",
  },
  emptyPrimaryButton: {
    borderColor: "rgba(28, 28, 30, 0.28)",
    backgroundColor: "rgba(28, 28, 30, 0.08)",
  },
  infoBanner: {
    borderColor: "#e1e5eb",
    backgroundColor: "rgba(249, 250, 251, 0.95)",
    borderWidth: 1,
    borderRadius: 18,
  },
});

export function SourcesScreen({
  forcedTab,
  hideBack = false,
}: {
  forcedTab?: SourceTab;
  hideBack?: boolean;
} = {}) {
  const router = useRouter();
  const params = useLocalSearchParams<{
    tab?: string;
    source_type?: string;
    q?: string;
  }>();
  const queryClient = useQueryClient();
  const backendOverrideEnabled = useSettingsStore(
    (state) => state.backendOverrideEnabled,
  );
  const backendOverrideBaseUrl = useSettingsStore(
    (state) => state.backendBaseUrl,
  );

  const [activeTab, setActiveTab] = useState<SourceTab>(
    () => forcedTab ?? parseSourceTab(params.tab),
  );
  const [discoverInput, setDiscoverInput] = useState(() => params.q ?? "");
  const [discoverQuery, setDiscoverQuery] = useState(() =>
    (params.q ?? "").trim(),
  );
  const [discoverSourceTypeFilter, setDiscoverSourceTypeFilter] =
    useState<DiscoverSourceFilter>(() => parseSourceFilter(params.source_type));
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
  const [startingDownloadItemIds, setStartingDownloadItemIds] = useState<
    Set<number>
  >(new Set());
  const [openDownloadMenuItemId, setOpenDownloadMenuItemId] = useState<
    number | null
  >(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pendingSubscribeSourceId, setPendingSubscribeSourceId] = useState<
    string | null
  >(null);
  const [
    pendingUnsubscribeSubscriptionId,
    setPendingUnsubscribeSubscriptionId,
  ] = useState<number | null>(null);
  const [localShelfItemCounts, setLocalShelfItemCounts] = useState<
    Record<number, number | null>
  >({});
  const [accountScope, setAccountScope] = useState<{
    activeAccountId: string | null;
    activeBackendBaseUrl: string | null;
  }>({
    activeAccountId: null,
    activeBackendBaseUrl: null,
  });
  const [imageAuthToken, setImageAuthToken] = useState<string | null>(null);

  useEffect(() => {
    trackScreenView("sources", {
      initial_tab: activeTab,
      source_filter: discoverSourceTypeFilter,
    });
  }, [activeTab, discoverSourceTypeFilter]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const registry = await readMobileAccountRegistry();
        if (cancelled) {
          return;
        }

        const activeAccount =
          registry.accounts.find(
            (account) => account.id === registry.activeAccountId,
          ) ?? null;

        setAccountScope({
          activeAccountId: registry.activeAccountId,
          activeBackendBaseUrl: activeAccount?.backendBaseUrl ?? null,
        });
      } catch {
        if (!cancelled) {
          setAccountScope({
            activeAccountId: null,
            activeBackendBaseUrl: null,
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      let token = await authService.getAccessToken();
      if (token && (await authService.isTokenExpired())) {
        try {
          await authService.refreshAccessToken();
          token = await authService.getAccessToken();
        } catch {
          token = null;
        }
      }

      if (!cancelled) {
        setImageAuthToken(token);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    accountScope.activeAccountId,
    accountScope.activeBackendBaseUrl,
    backendOverrideBaseUrl,
    backendOverrideEnabled,
  ]);

  const cacheScopeKey = useMemo(
    () =>
      buildSourceLibraryCacheScope({
        activeAccountId: accountScope.activeAccountId,
        activeBackendBaseUrl: accountScope.activeBackendBaseUrl,
        backendOverrideEnabled,
        backendOverrideBaseUrl,
      }),
    [
      accountScope.activeAccountId,
      accountScope.activeBackendBaseUrl,
      backendOverrideBaseUrl,
      backendOverrideEnabled,
    ],
  );

  const subscriptionsQuery = useQuery({
    queryKey: ["mobile-sources", cacheScopeKey, "subscriptions"],
    queryFn: () => sourcesApi.listSubscriptions(),
  });

  const downloadsQuery = useQuery({
    queryKey: ["mobile-sources", cacheScopeKey, "downloads"],
    queryFn: () => sourcesApi.listDownloads(),
  });

  const discoverQueryState = useQuery({
    queryKey: [
      "mobile-sources",
      cacheScopeKey,
      "discover",
      discoverQuery.trim(),
    ],
    queryFn: () =>
      sourcesApi.discoverSources(discoverQuery.trim() || undefined),
  });

  const shelfQuery = useQuery({
    queryKey: ["mobile-sources", cacheScopeKey, "shelf", activeSubId],
    queryFn: () => sourcesApi.getShelf(activeSubId as number),
    enabled: activeSubId !== null,
  });

  const subscriptions = subscriptionsQuery.data?.items ?? [];
  const discoverItems = discoverQueryState.data?.items ?? [];
  const filteredDiscoverItems = useMemo(() => {
    if (discoverSourceTypeFilter === "all") {
      return discoverItems;
    }
    return discoverItems.filter(
      (item) => item.source_type === discoverSourceTypeFilter,
    );
  }, [discoverItems, discoverSourceTypeFilter]);
  const shelfItems = shelfQuery.data?.items ?? [];

  useEffect(() => {
    const localSubs = subscriptions.filter((sub) =>
      isBuiltinLocalSource(sub.source_id),
    );
    if (localSubs.length === 0) {
      setLocalShelfItemCounts({});
      return;
    }

    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        localSubs.map(async (sub) => {
          try {
            const data = await sourcesApi.getShelf(sub.subscription_id, {
              includeCover: false,
            });
            return [
              sub.subscription_id,
              Array.isArray(data.items) ? data.items.length : 0,
            ] as const;
          } catch {
            return [sub.subscription_id, null] as const;
          }
        }),
      );

      if (!cancelled) {
        setLocalShelfItemCounts(Object.fromEntries(entries));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [subscriptions]);

  const effectiveSubscriptions = useMemo(
    () =>
      subscriptions.filter((sub) =>
        shouldIncludeSubscriptionInLibrary({
          sourceId: sub.source_id,
          localShelfItemCount: localShelfItemCounts[sub.subscription_id],
          isDesktopRuntime: false,
          backendOverrideEnabled,
        }),
      ),
    [backendOverrideEnabled, localShelfItemCounts, subscriptions],
  );

  useEffect(() => {
    if (forcedTab) {
      setActiveTab(forcedTab);
    } else {
      setActiveTab(parseSourceTab(params.tab));
    }
    setDiscoverSourceTypeFilter(parseSourceFilter(params.source_type));
    setDiscoverInput(params.q ?? "");
    setDiscoverQuery((params.q ?? "").trim());
  }, [forcedTab, params.q, params.source_type, params.tab]);

  useEffect(() => {
    if (effectiveSubscriptions.length === 0) {
      setActiveSubId(null);
      return;
    }
    const currentExists = effectiveSubscriptions.some(
      (item) => item.subscription_id === activeSubId,
    );
    if (!currentExists) {
      setActiveSubId(effectiveSubscriptions[0].subscription_id);
    }
  }, [activeSubId, effectiveSubscriptions]);

  useEffect(() => {
    setIsSourceMenuOpen(false);
    setOpenDownloadMenuItemId(null);
  }, [activeSubId, activeTab]);

  useEffect(() => {
    setActiveSubId(null);
    setIsSourceMenuOpen(false);
    setOpenDownloadMenuItemId(null);
    setMessage(null);
    setLocalShelfItemCounts({});
  }, [cacheScopeKey]);

  const subscriptionsBySourceId = useMemo(() => {
    const map = new Map<string, SourceSubscriptionItem>();
    for (const item of subscriptions) {
      map.set(item.source_id, item);
    }
    return map;
  }, [subscriptions]);

  const subscribedSourceIds = useMemo(() => {
    return new Set(subscriptions.map((item) => item.source_id));
  }, [subscriptions]);

  const activeSub = useMemo(
    () =>
      effectiveSubscriptions.find(
        (item) => item.subscription_id === activeSubId,
      ) ?? null,
    [activeSubId, effectiveSubscriptions],
  );
  const isPodcastSourceActive = activeSub?.source_type === "podcast";

  const { discoverItemCountBySourceId, discoverPreviewCoversBySourceId } =
    useDiscoverSourceMetrics({
      isDiscoverMode: activeTab === "discover",
      effectiveDiscoverItems: discoverItems,
      subscriptionBySourceId: subscriptionsBySourceId,
      cacheScopeKey,
    });

  const activePodcastDetailQuery = useQuery({
    queryKey: [
      "mobile-sources",
      cacheScopeKey,
      "podcast-detail",
      activeSub?.source_id,
    ],
    queryFn: async () => {
      const response = await sourcesApi.getDiscoverSourceDetail(
        activeSub?.source_id as string,
      );
      return (response?.source?.detail_json || {}) as PodcastSourceDetail;
    },
    enabled: activeSub?.source_type === "podcast" && !!activeSub?.source_id,
  });

  const downloadByItemId = useMemo(() => {
    const map = new Map<number, SourceDownloadItem>();
    for (const item of downloadsQuery.data?.items ?? []) {
      const existing = map.get(item.item_db_id);
      if (!existing || statusRank(item.status) > statusRank(existing.status)) {
        map.set(item.item_db_id, item);
      }
    }
    return map;
  }, [downloadsQuery.data?.items]);

  useEffect(() => {
    const hasInFlightDownloads = (downloadsQuery.data?.items ?? []).some(
      (item) => item.status === "downloading" || item.status === "queued",
    );

    if (!hasInFlightDownloads) {
      return;
    }

    const timer = setInterval(() => {
      void downloadsQuery.refetch();
    }, 1500);

    return () => clearInterval(timer);
  }, [downloadsQuery.data?.items, downloadsQuery.refetch]);

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["mobile-sources", cacheScopeKey],
      }),
    ]);
  };

  const subscribeMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (sourceId: string) => {
      setPendingSubscribeSourceId(sourceId);
      return sourcesApi.createSubscription(sourceId);
    },
    onSuccess: async (_data, sourceId) => {
      trackEvent({
        event_name: "sources_subscribe",
        module: "sources",
        action: "subscribe",
        source_type: "source_library",
        content_id: sourceId,
      });
      await refreshAll();
      setMessage("Source subscribed.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to subscribe.",
      );
    },
    onSettled: () => {
      setPendingSubscribeSourceId(null);
    },
  });

  const unsubscribeMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (subscriptionId: number) => {
      setPendingUnsubscribeSubscriptionId(subscriptionId);
      return sourcesApi.deleteSubscription(subscriptionId);
    },
    onSuccess: async (_data, subscriptionId) => {
      trackEvent({
        event_name: "sources_unsubscribe",
        module: "sources",
        action: "unsubscribe",
        source_type: "source_library",
        content_id: String(subscriptionId),
      });
      await refreshAll();
      setMessage("Source unsubscribed.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to unsubscribe.",
      );
    },
    onSettled: () => {
      setPendingUnsubscribeSubscriptionId(null);
    },
  });

  const refreshShelfMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (subscriptionId: number) =>
      sourcesApi.refreshShelf(subscriptionId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["mobile-sources", cacheScopeKey, "shelf", activeSubId],
      });
      setMessage("Shelf refresh requested.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to refresh shelf.",
      );
    },
  });

  const verifyDownloadMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (downloadId: number) =>
      sourcesApi.verifyDownload(downloadId, true),
    onSuccess: async () => {
      await downloadsQuery.refetch();
      setOpenDownloadMenuItemId(null);
      setMessage("Download verified.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to verify download.",
      );
    },
  });

  const deleteDownloadMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (downloadId: number) => sourcesApi.deleteDownload(downloadId),
    onSuccess: async () => {
      await downloadsQuery.refetch();
      setOpenDownloadMenuItemId(null);
      setMessage("Local download removed.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to remove download.",
      );
    },
  });

  const openItem = async (itemDbId: number, mode: string) => {
    setMessage(null);
    try {
      const data = await sourcesApi.openItem(itemDbId, mode);
      const targetPath = mapBackendRouteToMobile(data.path, data.query ?? {});
      trackEvent({
        event_name: "sources_open_item",
        module: "sources",
        action: "open_item",
        source_type: mode,
        content_id: String(itemDbId),
        attributes: { target_path: targetPath },
      });
      router.push(targetPath as never);
    } catch (error) {
      trackEvent({
        event_name: "sources_open_item_failed",
        module: "sources",
        action: "open_item",
        source_type: mode,
        content_id: String(itemDbId),
        success: false,
      });
      setMessage(
        error instanceof Error ? error.message : "Failed to open content.",
      );
    }
  };

  const startDownload = async (itemDbId: number, mode?: string) => {
    setMessage(null);
    try {
      setStartingDownloadItemIds((prev) => {
        const next = new Set(prev);
        next.add(itemDbId);
        return next;
      });
      setOpenDownloadMenuItemId(null);
      await sourcesApi.startDownload(itemDbId, mode);
      await downloadsQuery.refetch();
      trackEvent({
        event_name: "sources_start_download",
        module: "sources",
        action: "start_download",
        source_type: "source_library",
        content_id: String(itemDbId),
      });
      setMessage("Download started.");
    } catch (error) {
      trackEvent({
        event_name: "sources_start_download_failed",
        module: "sources",
        action: "start_download",
        source_type: "source_library",
        content_id: String(itemDbId),
        success: false,
      });
      setMessage(
        error instanceof Error ? error.message : "Failed to start download.",
      );
    } finally {
      setStartingDownloadItemIds((prev) => {
        const next = new Set(prev);
        next.delete(itemDbId);
        return next;
      });
    }
  };

  const loading =
    subscriptionsQuery.isLoading ||
    downloadsQuery.isLoading ||
    discoverQueryState.isLoading;
  const shelfLoading = shelfQuery.isLoading || refreshShelfMutation.isPending;
  const embeddedInTabs = hideBack;
  const visibleSubscribedDiscoverCount = useMemo(
    () =>
      filteredDiscoverItems.filter((item) =>
        subscribedSourceIds.has(item.source_id),
      ).length,
    [filteredDiscoverItems, subscribedSourceIds],
  );
  const discoverCountByType = useMemo(
    () => ({
      all: discoverItems.length,
      reading: discoverItems.filter((item) => item.source_type === "reading")
        .length,
      podcast: discoverItems.filter((item) => item.source_type === "podcast")
        .length,
      audiobook: discoverItems.filter(
        (item) => item.source_type === "audiobook",
      ).length,
    }),
    [discoverItems],
  );
  const headerTitle =
    activeTab === "discover" ? "Discover Sources" : "Source Library";
  const headerDescription =
    activeTab === "discover"
      ? "Search providers, filter source types, and manage subscriptions."
      : "Switch source, refresh shelf, and open learning modes.";
  const activeSourceSummary =
    activeSub?.summary ||
    (activeSub?.source_type
      ? formatSourceTypeLabel(activeSub.source_type)
      : undefined) ||
    "No source selected";

  return (
    <SafeAreaView
      edges={hideBack ? ["top", "left", "right"] : undefined}
      className="flex-1 bg-bg-base"
    >
      <View style={styles.pageShell}>
        <View style={styles.backgroundGradientTop} />
        <View style={styles.backgroundGradientMiddle} />
        <View style={styles.backgroundOrbPrimary} />
        <View style={styles.backgroundOrbSecondary} />
        <View pointerEvents="none" style={styles.gridOverlay}>
          {GRID_HORIZONTAL_LINES.map((top) => (
            <View
              key={`sources-grid-h-${top}`}
              style={[styles.gridLineHorizontal, { top }]}
            />
          ))}
          {GRID_VERTICAL_LINES.map((left) => (
            <View
              key={`sources-grid-v-${left}`}
              style={[styles.gridLineVertical, { left }]}
            />
          ))}
        </View>

        {loading ? (
          <View
            style={styles.foregroundLayer}
            className="items-center justify-center px-4"
          >
            <View
              style={styles.glassCard}
              className="w-full px-6 py-8 items-center"
            >
              <ActivityIndicator size="large" color="#1b1f24" />
              <Text className="mt-4 text-text-primary text-base font-semibold">
                Loading sources...
              </Text>
              <Text className="mt-1 text-center text-sm text-text-muted">
                Syncing subscriptions, downloads, and discover results.
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.foregroundLayer}>
            <ScrollView
              className="flex-1"
              contentContainerStyle={{
                paddingHorizontal: 16,
                paddingTop: embeddedInTabs ? 16 : 12,
                paddingBottom: 140,
              }}
              keyboardShouldPersistTaps="handled"
            >
              {hideBack ? null : (
                <TouchableOpacity
                  onPress={() => router.back()}
                  className="self-start mb-4 rounded-full border px-3 py-2 flex-row items-center"
                  style={styles.neutralBorderSurface}
                >
                  <ChevronLeft color="#4b5563" size={16} />
                  <Text className="ml-1.5 text-text-secondary text-xs font-semibold uppercase tracking-wide">
                    Back
                  </Text>
                </TouchableOpacity>
              )}

              <View className="mb-5">
                <Text className="text-4xl font-serif font-bold tracking-tight text-text-primary">
                  {headerTitle}
                </Text>
                <Text className="mt-2 text-sm leading-6 text-text-muted">
                  {headerDescription}
                </Text>
              </View>

              {forcedTab ? null : (
                <View style={styles.tabRail} className="mb-4 flex-row">
                  {(
                    [
                      ["library", "Library"],
                      ["discover", "Discover"],
                    ] as const
                  ).map(([tabId, label]) => {
                    const active = activeTab === tabId;
                    return (
                      <TouchableOpacity
                        key={`sources-mobile-tab-${tabId}`}
                        className="flex-1 px-3 py-2.5 items-center"
                        style={
                          active ? styles.tabPillActive : styles.tabPillInactive
                        }
                        onPress={() => setActiveTab(tabId)}
                      >
                        <Text
                          className={`text-xs font-semibold ${
                            active ? "text-text-inverse" : "text-text-muted"
                          }`}
                        >
                          {label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}

              {message ? (
                <View style={styles.infoBanner} className="mb-4 px-4 py-3">
                  <Text className="text-sm leading-6 text-text-muted">
                    {message}
                  </Text>
                </View>
              ) : null}

              {activeTab === "discover" ? (
                <>
                  <View style={styles.glassCard} className="mb-4 p-4">
                    <View className="flex-row gap-2">
                      <View
                        className="flex-1 px-3 h-11 flex-row items-center"
                        style={styles.searchInputShell}
                      >
                        <Search size={16} color="#6b7280" />
                        <TextInput
                          className="flex-1 ml-2 text-text-primary h-10"
                          placeholder="Search source providers..."
                          placeholderTextColor="#6b7280"
                          value={discoverInput}
                          onChangeText={setDiscoverInput}
                          onSubmitEditing={() =>
                            setDiscoverQuery(discoverInput.trim())
                          }
                          returnKeyType="search"
                        />
                        {discoverInput || discoverQuery ? (
                          <TouchableOpacity
                            className="rounded-full p-1"
                            onPress={() => {
                              setDiscoverInput("");
                              setDiscoverQuery("");
                            }}
                          >
                            <X size={14} color="#6b7280" />
                          </TouchableOpacity>
                        ) : null}
                      </View>
                      <TouchableOpacity
                        className="rounded-xl px-4 items-center justify-center"
                        style={styles.tabPillActive}
                        onPress={() => setDiscoverQuery(discoverInput.trim())}
                      >
                        <Text className="text-text-inverse text-xs font-semibold">
                          Search
                        </Text>
                      </TouchableOpacity>
                    </View>

                    <View className="mt-3 flex-row flex-wrap items-center gap-2">
                      <View style={styles.statsPill}>
                        <Text className="text-[11px] font-semibold text-text-secondary">
                          {filteredDiscoverItems.length} visible
                        </Text>
                      </View>
                      <View style={styles.statsPill}>
                        <Text className="text-[11px] font-semibold text-text-secondary">
                          {visibleSubscribedDiscoverCount} subscribed
                        </Text>
                      </View>
                      {discoverQuery ? (
                        <View style={styles.queryPill}>
                          <Text className="text-[11px] font-semibold text-text-secondary">
                            Query: {discoverQuery}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <View className="mt-3 flex-row flex-wrap gap-2">
                      {DISCOVER_FILTERS.map((filter) => {
                        const active = discoverSourceTypeFilter === filter.id;
                        return (
                          <TouchableOpacity
                            key={filter.id}
                            className="px-3 py-1.5 rounded-full border"
                            style={
                              active
                                ? styles.discoverFilterActive
                                : styles.discoverFilterInactive
                            }
                            onPress={() =>
                              setDiscoverSourceTypeFilter(filter.id)
                            }
                          >
                            <Text
                              className={`text-[11px] font-semibold ${
                                active
                                  ? "text-text-inverse"
                                  : "text-text-secondary"
                              }`}
                            >
                              {filter.label} ({discoverCountByType[filter.id]})
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>

                  <View className="gap-4">
                    {filteredDiscoverItems.length > 0 ? (
                      filteredDiscoverItems.map((item: SourceDiscoverItem) => {
                        const linkedSubscription = subscriptionsBySourceId.get(
                          item.source_id,
                        );
                        const subscribed = subscribedSourceIds.has(
                          item.source_id,
                        );
                        const isSubscribePending =
                          pendingSubscribeSourceId === item.source_id;
                        const isUnsubscribePending =
                          linkedSubscription !== undefined &&
                          pendingUnsubscribeSubscriptionId ===
                            linkedSubscription.subscription_id;
                        const isActionBusy =
                          isSubscribePending || isUnsubscribePending;
                        const modeOptions = (item.supports || []).filter(
                          (mode) => mode && mode !== item.source_type,
                        );
                        const displayModes = [item.source_type, ...modeOptions]
                          .filter(
                            (mode, index, list) => list.indexOf(mode) === index,
                          )
                          .slice(0, 3);
                        const tone = getBookTone(item.title);
                        const coverImages = (
                          discoverPreviewCoversBySourceId[item.source_id]
                            ?.length
                            ? discoverPreviewCoversBySourceId[item.source_id]
                            : [resolveSourceCoverUrl(item.cover_url)].filter(
                                Boolean,
                              )
                        ) as string[];
                        const stackedCoverImages =
                          coverImages.length >= 3
                            ? coverImages.slice(0, 3)
                            : coverImages.length === 2
                              ? [coverImages[0], coverImages[1], undefined]
                              : coverImages.length === 1
                                ? [undefined, coverImages[0], undefined]
                                : [];
                        const sourceCount =
                          discoverItemCountBySourceId[item.source_id];
                        const glowStyle =
                          item.source_type === "podcast"
                            ? { backgroundColor: "rgba(79, 70, 229, 0.16)" }
                            : item.source_type === "audiobook"
                              ? { backgroundColor: "rgba(180, 125, 38, 0.14)" }
                              : { backgroundColor: "rgba(28, 28, 30, 0.08)" };

                        return (
                          <View
                            key={item.source_id}
                            style={styles.discoverDeckCard}
                            className="p-5"
                          >
                            <View
                              style={[styles.discoverCardGlow, glowStyle]}
                            />

                            <View className="flex-row items-center justify-between">
                              <View
                                className="flex-row items-center"
                                style={[
                                  styles.subtleBadge,
                                  styles.discoverSourceBadge,
                                ]}
                              >
                                <Text className="text-[11px] font-semibold text-text-secondary">
                                  {formatSourceTypeLabel(item.source_type)}
                                </Text>
                              </View>
                              <View
                                className="flex-row items-center"
                                style={[
                                  styles.subtleBadge,
                                  styles.discoverSourceBadge,
                                ]}
                              >
                                <Text className="text-[11px] font-semibold text-text-secondary">
                                  {typeof sourceCount === "number"
                                    ? sourceCount.toLocaleString()
                                    : sourceCount === undefined
                                      ? "..."
                                      : "--"}
                                </Text>
                              </View>
                            </View>

                            <View className="mt-4 items-center">
                              <Text className="text-[28px] leading-9 text-text-primary font-serif font-bold text-center">
                                {item.title}
                              </Text>
                              <Text className="mt-2 text-sm leading-6 text-text-muted text-center">
                                {item.summary || "No summary available."}
                              </Text>
                            </View>

                            <View className="mt-5 flex-row items-start justify-center gap-5">
                              {displayModes.map((mode) => {
                                const ModeIcon = getModeIcon(mode);
                                return (
                                  <View
                                    key={`${item.source_id}-${mode}`}
                                    className="items-center"
                                    style={{ width: 78 }}
                                  >
                                    <ModeIcon size={18} color="#4b5563" />
                                    <Text className="mt-1 text-[11px] text-text-secondary text-center font-medium">
                                      {formatModeLabel(mode)}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>

                            <TouchableOpacity
                              className="mt-5 w-full rounded-xl px-4 py-3 items-center justify-center"
                              style={
                                subscribed
                                  ? styles.neutralBorderSurface
                                  : styles.tabPillActive
                              }
                              disabled={
                                isActionBusy ||
                                (subscribed && !linkedSubscription)
                              }
                              onPress={() => {
                                if (subscribed) {
                                  if (!linkedSubscription) return;
                                  unsubscribeMutation.mutate(
                                    linkedSubscription.subscription_id,
                                  );
                                  return;
                                }
                                subscribeMutation.mutate(item.source_id);
                              }}
                            >
                              <Text
                                className={`text-sm font-semibold ${
                                  subscribed
                                    ? "text-text-secondary"
                                    : "text-text-inverse"
                                }`}
                              >
                                {subscribed ? "Subscribed" : "Subscribe"}
                              </Text>
                            </TouchableOpacity>

                            <View
                              className="mt-6"
                              style={styles.coverStackFrame}
                            >
                              {[
                                {
                                  left: 24,
                                  top: 18,
                                  width: 76,
                                  height: 92,
                                  rotate: "-11deg",
                                  opacity: 0.92,
                                },
                                {
                                  left: 92,
                                  top: 6,
                                  width: 86,
                                  height: 102,
                                  rotate: "0deg",
                                  opacity: 1,
                                },
                                {
                                  left: 168,
                                  top: 18,
                                  width: 76,
                                  height: 92,
                                  rotate: "11deg",
                                  opacity: 0.92,
                                },
                              ].map((card, coverIndex) => {
                                const isPrimary = coverIndex === 1;
                                const imageUrl = stackedCoverImages[coverIndex];
                                return (
                                  <View
                                    key={`${item.source_id}-cover-${coverIndex}`}
                                    style={[
                                      styles.coverStackCard,
                                      {
                                        left: card.left,
                                        top: card.top,
                                        width: card.width,
                                        height: card.height,
                                        opacity: card.opacity,
                                        transform: [{ rotate: card.rotate }],
                                        backgroundColor: tone.cover,
                                      },
                                    ]}
                                  >
                                    {imageUrl ? (
                                      <Image
                                        source={buildSourceCoverImageSource(
                                          imageUrl,
                                          imageAuthToken,
                                        )}
                                        style={styles.coverMediaFill}
                                        resizeMode="cover"
                                      />
                                    ) : (
                                      <>
                                        <View
                                          style={{
                                            position: "absolute",
                                            left: 0,
                                            top: 0,
                                            bottom: 0,
                                            width: 10,
                                            backgroundColor: tone.spine,
                                          }}
                                        />
                                        <View className="absolute left-3 right-2 top-3 rounded-md border border-white/35 bg-white/15 px-2 py-2">
                                          <Text
                                            className="text-[9px] font-bold leading-3"
                                            style={{ color: tone.text }}
                                            numberOfLines={2}
                                          >
                                            {item.title}
                                          </Text>
                                        </View>
                                      </>
                                    )}
                                    <View style={styles.coverStackOverlay} />
                                    <Text
                                      className="absolute left-3 bottom-3 text-lg font-bold"
                                      style={{ color: tone.text }}
                                    >
                                      {getBookMonogram(item.title)}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>
                          </View>
                        );
                      })
                    ) : (
                      <View style={styles.emptyCard} className="px-4 py-5">
                        <Text className="text-sm text-text-muted">
                          {discoverQuery
                            ? "No sources matched this query. Try clearing search or switching source type."
                            : "No sources in this category."}
                        </Text>
                      </View>
                    )}
                  </View>
                </>
              ) : effectiveSubscriptions.length > 0 ? (
                <>
                  <View style={styles.elevatedGlassCard} className="mb-5 p-4">
                    <Text className="mb-2 text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
                      Active Source
                    </Text>

                    <TouchableOpacity
                      className="w-full px-3 py-3"
                      style={styles.selectorButton}
                      onPress={() => setIsSourceMenuOpen((prev) => !prev)}
                    >
                      <View className="pr-6">
                        <Text
                          className="text-sm font-semibold text-text-primary"
                          numberOfLines={1}
                        >
                          {activeSub?.title ?? "Select source"}
                        </Text>
                        <Text
                          className="mt-0.5 text-xs text-text-muted"
                          numberOfLines={1}
                        >
                          {activeSourceSummary}
                        </Text>
                      </View>
                      <ChevronDown
                        size={16}
                        color="#6b7280"
                        style={{
                          position: "absolute",
                          right: 12,
                          top: "50%",
                          transform: [
                            { translateY: -8 },
                            { rotate: isSourceMenuOpen ? "180deg" : "0deg" },
                          ],
                        }}
                      />
                    </TouchableOpacity>

                    {isSourceMenuOpen ? (
                      <View style={styles.selectorMenu} className="mt-2 p-1.5">
                        {effectiveSubscriptions.map((sub) => {
                          const active = sub.subscription_id === activeSubId;
                          return (
                            <TouchableOpacity
                              key={sub.subscription_id}
                              className="mb-1 rounded-xl border px-3 py-2 last:mb-0"
                              style={
                                active
                                  ? styles.selectorMenuItemActive
                                  : styles.selectorMenuItemInactive
                              }
                              onPress={() => {
                                setActiveSubId(sub.subscription_id);
                                setIsSourceMenuOpen(false);
                              }}
                            >
                              <View className="flex-row items-center justify-between gap-2">
                                <Text
                                  className="flex-1 text-sm font-semibold text-text-primary"
                                  numberOfLines={1}
                                >
                                  {getSubscriptionLabel(sub)}
                                </Text>
                                <View
                                  style={[
                                    styles.subtleBadge,
                                    styles.discoverSourceBadge,
                                  ]}
                                >
                                  <Text className="text-[10px] uppercase text-text-muted">
                                    {formatSourceTypeLabel(sub.source_type)}
                                  </Text>
                                </View>
                              </View>
                              {sub.summary ? (
                                <Text
                                  className="mt-1 text-xs text-text-muted"
                                  numberOfLines={1}
                                >
                                  {sub.summary}
                                </Text>
                              ) : null}
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    ) : null}

                    {!isPodcastSourceActive ? (
                      <TouchableOpacity
                        disabled={
                          activeSubId === null || refreshShelfMutation.isPending
                        }
                        className="self-start mt-3 flex-row items-center rounded-full px-5"
                        style={[
                          styles.refreshButton,
                          styles.libraryRefreshButton,
                          activeSubId === null || refreshShelfMutation.isPending
                            ? styles.primaryButtonDisabled
                            : undefined,
                        ]}
                        onPress={() => {
                          if (activeSubId !== null) {
                            refreshShelfMutation.mutate(activeSubId);
                          }
                        }}
                      >
                        <RefreshCw size={14} color="#ffffff" />
                        <Text className="ml-2 text-sm font-semibold text-text-inverse">
                          Refresh Shelf
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  {isPodcastSourceActive ? (
                    <PodcastSourceLibraryPanel
                      sourceTitle={activeSub?.title ?? "Podcast Source"}
                      sourceSummary={activeSub?.summary}
                      activeRssUrl={activePodcastDetailQuery.data?.rss_url}
                      activeAuthor={activePodcastDetailQuery.data?.author}
                      activeCategory={activePodcastDetailQuery.data?.category}
                      unsubscribing={
                        activeSubId !== null &&
                        pendingUnsubscribeSubscriptionId === activeSubId
                      }
                      onNotify={setMessage}
                      onUnsubscribe={() => {
                        if (activeSubId !== null) {
                          unsubscribeMutation.mutate(activeSubId);
                        }
                      }}
                    />
                  ) : shelfLoading && shelfItems.length === 0 ? (
                    <View
                      style={styles.glassCard}
                      className="items-center px-4 py-6"
                    >
                      <ActivityIndicator size="small" color="#1b1f24" />
                      <Text className="mt-3 text-sm text-text-muted">
                        Loading shelf items...
                      </Text>
                    </View>
                  ) : shelfItems.length === 0 ? (
                    <View style={styles.emptyCard} className="px-4 py-5">
                      <Text className="text-sm text-text-muted">
                        No items in this source shelf yet.
                      </Text>
                    </View>
                  ) : (
                    <View>
                      {shelfLoading ? (
                        <View
                          style={styles.libraryBackgroundBadge}
                          className="mb-3"
                        >
                          <ActivityIndicator size="small" color="#6b7280" />
                          <Text className="ml-2 text-xs font-medium text-text-muted">
                            Updating shelf in background...
                          </Text>
                        </View>
                      ) : null}

                      <View style={styles.libraryGrid}>
                        {shelfItems.map((item) => {
                          const sortedEntries = Object.entries(
                            item.mode_capabilities ?? {},
                          ).sort((a, b) => {
                            const rankDiff =
                              getCapabilityRank(b[1]) - getCapabilityRank(a[1]);
                            if (rankDiff !== 0) return rankDiff;
                            return a[0].localeCompare(b[0]);
                          });
                          const actionableEntries = sortedEntries.filter(
                            ([, capability]) => capability !== "unsupported",
                          );
                          const nativeModes = sortedEntries
                            .filter(([, capability]) => capability === "native")
                            .map(([mode]) => mode);
                          const primaryNativeMode = nativeModes[0] ?? null;
                          const downloadMode =
                            primaryNativeMode ??
                            getPreferredDownloadMode(
                              item,
                              activeSub?.source_type,
                            ) ??
                            undefined;
                          const hasDownloadableNative = Boolean(
                            (item.resources?.native || []).some((resource) =>
                              Boolean(
                                resource.download_url &&
                                resource.download_url.trim().length > 0,
                              ),
                            ),
                          );
                          const tone = getBookTone(item.title);
                          const download =
                            downloadByItemId.get(item.item_db_id) ?? null;
                          const isStarting = startingDownloadItemIds.has(
                            item.item_db_id,
                          );
                          const isDownloading =
                            isStarting ||
                            download?.status === "downloading" ||
                            download?.status === "queued";
                          const needsRetry =
                            download?.status === "failed" ||
                            download?.status === "missing" ||
                            download?.status === "deleted";
                          const isDownloadMenuOpen =
                            openDownloadMenuItemId === item.item_db_id;
                          const canTriggerDownload =
                            Boolean(downloadMode) && hasDownloadableNative;
                          const canDownloadNow =
                            canTriggerDownload &&
                            !isDownloading &&
                            download?.status !== "completed";
                          const coverImageUrl = resolveSourceCoverUrl(
                            item.cover_url,
                          );
                          const CoverFallbackIcon =
                            activeSub?.source_type === "audiobook"
                              ? Headphones
                              : BookOpen;
                          const progressPercent =
                            isDownloading &&
                            download?.total_bytes &&
                            download.total_bytes > 0
                              ? Math.min(
                                  100,
                                  Math.max(
                                    0,
                                    (download.progress_bytes /
                                      download.total_bytes) *
                                      100,
                                  ),
                                )
                              : 0;

                          return (
                            <View
                              key={item.item_db_id}
                              style={[
                                styles.libraryGridCell,
                                isDownloadMenuOpen
                                  ? styles.libraryGridCellRaised
                                  : undefined,
                              ]}
                            >
                              <View
                                style={styles.libraryItemShell}
                                className="p-3"
                              >
                                <View className="relative">
                                  <View
                                    className="overflow-hidden rounded-[20px] border"
                                    style={[
                                      styles.libraryItemCover,
                                      { backgroundColor: tone.cover },
                                    ]}
                                  >
                                    {coverImageUrl ? (
                                      <Image
                                        source={buildSourceCoverImageSource(
                                          coverImageUrl,
                                          imageAuthToken,
                                        )}
                                        style={styles.coverMediaFill}
                                        resizeMode="cover"
                                      />
                                    ) : (
                                      <>
                                        <View
                                          style={{
                                            position: "absolute",
                                            left: 0,
                                            top: 0,
                                            bottom: 0,
                                            width: 14,
                                            backgroundColor: tone.spine,
                                          }}
                                        />
                                        <View
                                          className="absolute inset-x-4 top-6 items-center rounded-xl border px-3 py-3"
                                          style={
                                            styles.libraryCoverFallbackPanel
                                          }
                                        >
                                          <CoverFallbackIcon
                                            size={18}
                                            color={tone.text}
                                          />
                                          <Text
                                            className="mt-2 text-center text-[10px] font-semibold leading-4"
                                            style={{ color: tone.text }}
                                            numberOfLines={2}
                                          >
                                            {item.title}
                                          </Text>
                                        </View>
                                      </>
                                    )}

                                    <View
                                      style={{
                                        ...StyleSheet.absoluteFillObject,
                                        backgroundColor:
                                          "rgba(27, 31, 36, 0.14)",
                                      }}
                                    />

                                    <Text
                                      className="absolute bottom-3 left-3 text-lg font-bold"
                                      style={{ color: tone.text }}
                                    >
                                      {getBookMonogram(item.title)}
                                    </Text>

                                    {download ? (
                                      <View
                                        className="absolute left-3 top-3 rounded-full border px-2.5 py-1"
                                        style={styles.libraryStatusBadge}
                                      >
                                        <Text
                                          className={`text-[10px] font-semibold uppercase ${getDownloadTone(download.status)}`}
                                        >
                                          {download.status}
                                        </Text>
                                      </View>
                                    ) : null}

                                    <View style={styles.libraryCoverButtonRow}>
                                      <TouchableOpacity
                                        style={[
                                          styles.coverActionButton,
                                          download?.status === "completed"
                                            ? styles.coverActionButtonCompleted
                                            : isDownloading
                                              ? styles.coverActionButtonBusy
                                              : needsRetry
                                                ? styles.subtleWarningChip
                                                : undefined,
                                        ]}
                                        disabled={!canDownloadNow}
                                        onPress={() => {
                                          if (!downloadMode) {
                                            return;
                                          }
                                          void startDownload(
                                            item.item_db_id,
                                            downloadMode,
                                          );
                                        }}
                                      >
                                        {isDownloading ? (
                                          <ActivityIndicator
                                            size="small"
                                            color="#4f46e5"
                                          />
                                        ) : download?.status === "completed" ? (
                                          <Check size={16} color="#16a34a" />
                                        ) : (
                                          <Download size={15} color="#ffffff" />
                                        )}
                                      </TouchableOpacity>

                                      <TouchableOpacity
                                        style={styles.libraryMenuButton}
                                        onPress={() => {
                                          setOpenDownloadMenuItemId((prev) =>
                                            prev === item.item_db_id
                                              ? null
                                              : item.item_db_id,
                                          );
                                        }}
                                      >
                                        <MoreHorizontal
                                          size={15}
                                          color="#ffffff"
                                        />
                                      </TouchableOpacity>
                                    </View>

                                    {progressPercent > 0 ? (
                                      <View className="absolute inset-x-0 bottom-0">
                                        <View style={styles.progressTrack}>
                                          <View
                                            style={[
                                              styles.progressFill,
                                              { width: `${progressPercent}%` },
                                            ]}
                                          />
                                        </View>
                                      </View>
                                    ) : null}
                                  </View>

                                  {isDownloadMenuOpen ? (
                                    <View
                                      style={styles.libraryDownloadMenu}
                                      className="p-1.5"
                                    >
                                      {download?.last_error ? (
                                        <Text className="px-2 pb-1 text-xs text-accent-danger">
                                          {download.last_error}
                                        </Text>
                                      ) : null}

                                      {canTriggerDownload ? (
                                        <TouchableOpacity
                                          className="flex-row items-center justify-between"
                                          style={styles.libraryDownloadMenuItem}
                                          disabled={isDownloading}
                                          onPress={() => {
                                            if (!downloadMode) {
                                              return;
                                            }
                                            void startDownload(
                                              item.item_db_id,
                                              downloadMode,
                                            );
                                          }}
                                        >
                                          <Text className="text-sm text-text-primary">
                                            {download?.status === "completed"
                                              ? "Re-download"
                                              : needsRetry
                                                ? "Retry download"
                                                : "Download"}
                                          </Text>
                                          <Download size={14} color="#1b1f24" />
                                        </TouchableOpacity>
                                      ) : null}

                                      {download ? (
                                        <>
                                          <TouchableOpacity
                                            className="flex-row items-center justify-between"
                                            style={
                                              styles.libraryDownloadMenuItem
                                            }
                                            onPress={() =>
                                              verifyDownloadMutation.mutate(
                                                download.download_id,
                                              )
                                            }
                                          >
                                            <Text className="text-sm text-text-secondary">
                                              Check file
                                            </Text>
                                            <ShieldCheck
                                              size={14}
                                              color="#6b7280"
                                            />
                                          </TouchableOpacity>
                                          <TouchableOpacity
                                            className="flex-row items-center justify-between"
                                            style={
                                              styles.libraryDownloadMenuItem
                                            }
                                            onPress={() =>
                                              deleteDownloadMutation.mutate(
                                                download.download_id,
                                              )
                                            }
                                          >
                                            <Text className="text-sm text-text-secondary">
                                              Delete local file
                                            </Text>
                                            <Trash2 size={14} color="#6b7280" />
                                          </TouchableOpacity>
                                        </>
                                      ) : null}

                                      {!download && !canTriggerDownload ? (
                                        <Text className="px-2 py-1 text-xs text-text-muted">
                                          No download actions available.
                                        </Text>
                                      ) : null}
                                    </View>
                                  ) : null}
                                </View>

                                <View className="mt-3">
                                  <Text
                                    className="text-sm font-semibold leading-5 text-text-primary"
                                    numberOfLines={2}
                                  >
                                    {item.title}
                                  </Text>
                                  <Text className="mt-1 text-xs text-text-muted">
                                    {formatShelfItemTime(item, download)}
                                  </Text>

                                  <Text className="mt-3 text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
                                    Open In
                                  </Text>
                                  {actionableEntries.length > 0 ? (
                                    <View className="mt-2 flex-row flex-wrap gap-1.5">
                                      {actionableEntries.map(
                                        ([mode, capability]) => (
                                          <TouchableOpacity
                                            key={`${item.item_db_id}-${mode}`}
                                            className="rounded-full border px-2.5 py-1"
                                            style={
                                              capability === "native"
                                                ? styles.modeChipNative
                                                : styles.modeChipFallback
                                            }
                                            onPress={() =>
                                              void openItem(
                                                item.item_db_id,
                                                mode,
                                              )
                                            }
                                          >
                                            <Text
                                              className={`text-[10px] font-semibold ${
                                                capability === "native"
                                                  ? "text-text-primary"
                                                  : "text-text-secondary"
                                              }`}
                                              numberOfLines={1}
                                            >
                                              {formatModeLabel(mode)}
                                            </Text>
                                          </TouchableOpacity>
                                        ),
                                      )}
                                    </View>
                                  ) : (
                                    <Text className="mt-1 text-xs text-text-muted">
                                      No available mode.
                                    </Text>
                                  )}
                                </View>
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    </View>
                  )}
                </>
              ) : (
                <View style={styles.emptyCard} className="px-5 py-6">
                  <Text className="text-lg font-semibold text-text-primary">
                    No subscribed sources
                  </Text>
                  <Text className="mt-2 text-sm leading-6 text-text-muted">
                    Library only shows subscribed sources and their item list.
                  </Text>
                  <TouchableOpacity
                    className="self-start mt-4 rounded-full border px-4 py-2"
                      style={styles.emptyPrimaryButton}
                      onPress={() => {
                        if (forcedTab) {
                          router.push(
                            mobileRoutes.tabSources({ tab: "discover" }) as never,
                          );
                          return;
                        }
                        setActiveTab("discover");
                    }}
                  >
                    <Text className="text-xs font-semibold uppercase text-text-secondary">
                      Go to Discover
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </ScrollView>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

export default function SourcesRoute() {
  return <SourcesScreen />;
}
