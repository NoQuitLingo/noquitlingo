import { playMobileHaptic } from "../../../lib/mobileHaptics";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  SectionList,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import { ScrollView as GestureScrollView } from "react-native-gesture-handler";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  classifyPodcastSearchInput,
  usePodcastSearch,
} from "@lumoralingo/shared";
import { useMobilePodcastSubscriptions } from "../subscriptionQueries";
import {
  useMobilePodcastCategories as usePodcastCategories,
  useMobileTrendingPodcasts as useTrendingPodcasts,
  useMobilePodcastFavorites as usePodcastFavorites,
} from "../libraryQueries";
import { useMobilePodcastRecentlyPlayed } from "../recentlyPlayedQueries";
import { useMobilePodcastPlaylists } from "../useMobilePodcastPlaylists";
import { resolvePodcastReadAction } from "../resolvePodcastReadAction";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { podcastActivity } from "@lumoralingo/shared/current-activity";
import {
  authService,
  podcastApi,
  type PodcastEpisode,
  type PodcastFavoriteItem,
  type PodcastFeed,
} from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  selectCurrentEpisode,
  useDownloadStore,
  usePodcastStore,
} from "@lumoralingo/store";
import { downloadService } from "../../../services/DownloadService";
import { usePodcastMutations } from "@lumoralingo/shared";
import {
  addEpisodeToPlaylist,
  createPlaylist,
  createPlaylistWithEpisode,
  deletePlaylist,
  getPlaylists,
  removeEpisodeFromPlaylist,
  type PodcastPlaylist,
} from "../../../utils/podcastPlaylists";
import {
  writeAsStringAsync,
  cacheDirectory,
  EncodingType,
} from "expo-file-system/legacy";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import { mobileRoutes } from "../../../navigation/routes";
import { resolveAssetUrl } from "../../../utils/navHelpers";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { refreshMobileQueryConnectivity } from "../../../lib/queryLifecycle";
import {
  getScopedPodcastDownload,
  selectScopedPodcastActiveDownloads,
  selectScopedPodcastDownloads,
} from "../downloadScope";
import { confirmPodcastDownloadDeletion } from "../downloadDeletion";
import { withFeedImageFallback } from "../episodeMetadata";
import { PodcastArtworkImage } from "../PodcastArtworkImage";
import { PodcastTabPager } from "../PodcastTabPager";
import {
  PodcastHomeDownloadedPlaybackRow,
  PodcastHomeFavoritePlaybackRow,
} from "../PodcastHomePlaybackRows";
import { PodcastDownloadTaskRow } from "../PodcastDownloadTaskRow";
import { PodcastNewPlaylistButton } from "../PodcastNewPlaylistButton";
import { PodcastPlaylistList } from "../PodcastPlaylistList";
import { usePodcastPlaylistCovers } from "../usePodcastPlaylistCovers";
import {
  reconcilePodcastPlaylists,
  upsertPodcastPlaylist,
} from "../podcastPlaylistState";
import { PodcastPlaylistModal } from "../PodcastPlaylistModal";
import { PodcastPlaylistEditorSheet } from "../PodcastPlaylistEditorSheet";
import { PodcastImportReportSurface } from "../PodcastImportReportSurface";
import { getPodcastSubscriptionErrorMessage } from "../podcastSubscriptionFeedback";
import {
  performPodcastSubscriptionImport,
  PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK,
  PODCAST_SUBSCRIPTION_IMPORT_INTERRUPTED_FEEDBACK,
  PODCAST_SUBSCRIPTION_REFRESH_AFTER_IMPORT_NOTICE,
  type PodcastSubscriptionImportReport,
} from "../podcastSubscriptionImportFlow";
import { usePodcastIntensiveListeningAction } from "../usePodcastIntensiveListeningAction";
import {
  CloudOff,
  Download,
  Heart,
  Library,
  ListMusic,
  Clock,
  ChevronDown,
  RefreshCw,
  Rss,
  Search,
  Upload,
} from "lucide-react-native";
import {
  IconButton,
  NativeBottomSheet,
  SearchInput,
  SurfaceCard,
} from "../../../components/ui";
import {
  confirmNativeDialog,
  showNativeAlert,
} from "../../../components/ui/nativeDialog";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { ForwardChevronIcon } from "../../../components/ui/DirectionalIcons";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import {
  getPodcastFeedAccessCounts,
  sortPodcastFeedsByAccessCount,
  type PodcastFeedAccessCounts,
} from "../../../utils/podcastFeedAccess";
import {
  CARD_IMAGE_PLACEHOLDER,
  LibraryFeedCard,
  PodcastDiscoveryCard,
  type PodcastCardItem,
} from "../PodcastCards";
import {
  buildDownloadCoverImageMap,
  filterRecentlyPlayedItems,
  formatClockTime,
  getRecentlyPlayedProgressPercent,
  groupFavoritesByFeed,
  getVisibleFavoriteFeedSections,
  isSamePodcastEpisodeIdentity,
  normalizeDownloadEpisodeMetadata,
  resolvePodcastArtworkImageUrl,
  resolvePodcastArtworkImageUrls,
  resolvePodcastEpisodeArtworkImageUrls,
  resolveDownloadedEpisodeCoverImageUrls,
  normalizeTopTab,
  readStringParam,
  sortFavoritesByFavoriteTime,
  type PodcastTopTab,
} from "../podcastHomeHelpers";
import { rgbaToken } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

const mergeArtworkImageUrls = (...urlGroups: readonly string[][]) => {
  const urls: string[] = [];
  for (const group of urlGroups) {
    for (const url of group) {
      if (url && !urls.includes(url)) {
        urls.push(url);
      }
    }
  }
  return urls;
};

const styles = createThemedStyles(({ colors }) => ({
  neutralBorder: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
  },
  libraryColumnWrapper: {
    justifyContent: "space-between",
  },
  libraryListContent: {
    paddingBottom: 142,
  },
  libraryToolbarButton: {
    borderRadius: 999,
  },
  discoverySearchButton: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
    borderRadius: 16,
    height: 56,
    width: 56,
  },
  discoverySearchField: {
    height: 56,
  },
  discoveryCategoryActive: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  discoveryCategoryInactive: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
  },
  discoveryCategoryContent: {
    gap: 8,
    paddingEnd: 4,
  },
  discoveryEmptyState: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderStyle: "dashed",
    borderWidth: 1,
  },
  sortChip: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  sortChipActive: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
    borderColor: "transparent",
  },
  sortChipInactive: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
  },
  continuePlaceholder: {
    height: 252,
    justifyContent: "center",
    alignItems: "center",
  },
  recentlyPlayedOverlay: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.16),
  },
  recentlyPlayedProgressTrack: {
    backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.82),
  },
  emptyIconSurface: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
  },
  modalScrimMuted: {
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.4),
  },
}));

const topTabMeta: Array<{
  key: PodcastTopTab;
  Icon: typeof Library;
}> = [
  { key: "library", Icon: Library },
  { key: "search", Icon: Search },
  { key: "downloads", Icon: CloudOff },
  { key: "favorites", Icon: Heart },
  { key: "playlists", Icon: ListMusic },
];

const formatTopTabLabel = (
  tab: PodcastTopTab,
  t: ReturnType<typeof useI18n>["t"],
) => {
  if (tab === "search") return t("podcast:tabs.search");
  if (tab === "downloads") return t("podcast:tabs.downloads");
  if (tab === "favorites") return t("podcast:tabs.favorites");
  if (tab === "playlists") return t("podcast:tabs.playlists");
  return t("podcast:tabs.library");
};

const PODCAST_DISCOVERY_LIMIT = 100;

// Playback metadata can repair a download without re-rendering the retained
// Home/list tree for every active-episode change.
function PodcastDownloadArtworkRepair({
  downloadScopeKey,
  setDownloadCoverImageByEpisodeId,
}: {
  downloadScopeKey: string | null;
  setDownloadCoverImageByEpisodeId: Dispatch<
    SetStateAction<Record<number, string>>
  >;
}) {
  const currentPodcastEpisode = usePodcastStore(selectCurrentEpisode);
  useEffect(() => {
    if (!downloadScopeKey || !currentPodcastEpisode?.id) {
      return;
    }

    const imageUrl = resolvePodcastArtworkImageUrl(
      currentPodcastEpisode,
      resolveAssetUrl,
    );
    if (!imageUrl) {
      return;
    }

    const store = useDownloadStore.getState();
    const currentDownload = getScopedPodcastDownload(
      store.downloads,
      currentPodcastEpisode.id,
      downloadScopeKey,
    );
    if (
      !isSamePodcastEpisodeIdentity(
        currentPodcastEpisode,
        currentDownload?.episode,
      )
    ) {
      return;
    }

    const currentImageUrl = currentDownload?.episode.image_url?.trim();
    // Keep the list's hydrated/displayed candidate first. Playback may repair
    // saved metadata below, but must not alternate feed/episode cover URLs each
    // time the player opens and the Downloads metadata refresh runs on return.
    setDownloadCoverImageByEpisodeId((prev) =>
      prev[currentPodcastEpisode.id] || currentImageUrl === imageUrl
        ? prev
        : { ...prev, [currentPodcastEpisode.id]: currentImageUrl || imageUrl },
    );

    if (currentDownload && currentImageUrl !== imageUrl) {
      store.updateDownloadEpisode(
        currentPodcastEpisode.id,
        { image_url: imageUrl },
        downloadScopeKey,
      );
    }
  }, [
    currentPodcastEpisode,
    downloadScopeKey,
    setDownloadCoverImageByEpisodeId,
  ]);
  return null;
}

export function PodcastHomeScreen() {
  const { surfaces, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  const router = useRouter();
  const params = useLocalSearchParams<{
    tab?: string | string[];
  }>();
  const { width: viewportWidth } = useWindowDimensions();

  const routeTab = normalizeTopTab(readStringParam(params.tab));
  const [activeTab, setActiveTab] = useState<PodcastTopTab>(routeTab);
  const [tabNavigationRequest, setTabNavigationRequest] = useState({
    tab: routeTab,
  });
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isResolvingRssFeed, setIsResolvingRssFeed] = useState(false);
  const [selectedPodcastCategorySlug, setSelectedPodcastCategorySlug] =
    useState<string | null>(null);
  const downloadScopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey: downloadScopeKey, enabled: Boolean(downloadScopeKey) }),
    [downloadScopeKey],
  );
  const podcastDiscoveryQueryOptions = useMemo(
    () => ({
      ...podcastQueryOptions,
      category: selectedPodcastCategorySlug,
      limit: PODCAST_DISCOVERY_LIMIT,
      enabled: podcastQueryOptions.enabled && activeTab === "search",
    }),
    [activeTab, podcastQueryOptions, selectedPodcastCategorySlug],
  );

  useEffect(() => {
    setActiveTab(routeTab);
    setTabNavigationRequest({ tab: routeTab });
  }, [routeTab]);

  useEffect(() => {
    if (searchInput.trim().length === 0 && searchQuery.length > 0) {
      setSearchQuery("");
    }
  }, [searchInput, searchQuery]);

  const {
    feeds: subscriptions,
    hasLoaded: subscriptionsLoaded,
    hasError: subscriptionsError,
    failure: subscriptionsFailure,
    refetch,
  } = useMobilePodcastSubscriptions(podcastQueryOptions);
  const { categories: podcastCategories, failure: podcastCategoriesFailure } =
    usePodcastCategories(podcastDiscoveryQueryOptions);
  const {
    trending,
    isLoading: trendingLoading,
    isPaused: trendingPaused,
    hasError: trendingError,
    errorCode: trendingErrorCode,
    failure: trendingFailure,
    refetch: refetchTrending,
  } = useTrendingPodcasts(PODCAST_DISCOVERY_LIMIT, {
    ...podcastDiscoveryQueryOptions,
    enabled:
      podcastDiscoveryQueryOptions.enabled &&
      !searchQuery.trim() &&
      !isResolvingRssFeed,
  });
  const {
    results: searchResults,
    isLoading: searchLoading,
    isPaused: searchPaused,
    hasError: searchError,
    errorCode: searchErrorCode,
    failure: searchFailure,
    refetch: refetchSearch,
  } = usePodcastSearch(searchQuery, podcastDiscoveryQueryOptions);
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);
  const {
    items: favoriteItems,
    isLoading: favoritesLoading,
    isPaused: favoritesPaused,
    hasError: favoritesError,
    failure: favoritesFailure,
    refetch: refetchFavorites,
  } = usePodcastFavorites(200, 0, {
    ...podcastQueryOptions,
    // A swipe reveals retained pages before React acknowledges the selection.
    // Keep admitted local data observed; only remote refresh follows the tab.
    synchronize: activeTab === "favorites" || activeTab === "downloads",
  });
  const { subscribe, unsubscribe, addFavorite, removeFavorite, isSubscribing } =
    usePodcastMutations(podcastQueryOptions);

  useEffect(() => {
    if (!subscriptionsFailure) return;
    reportMobileActionFailure(subscriptionsFailure, {
      operation: "podcast.subscriptions.load",
    });
  }, [subscriptionsFailure]);

  useEffect(() => {
    if (!podcastCategoriesFailure) return;
    reportMobileActionFailure(podcastCategoriesFailure, {
      operation: "podcast.discovery.categories.load",
      severity: "warning",
    });
  }, [podcastCategoriesFailure]);

  useEffect(() => {
    const discoveryFailure = searchQuery.trim()
      ? searchFailure
      : trendingFailure;
    if (!discoveryFailure) return;
    reportMobileActionFailure(discoveryFailure, {
      operation: searchQuery.trim()
        ? "podcast.discovery.search"
        : "podcast.discovery.trending",
    });
  }, [searchFailure, searchQuery, trendingFailure]);

  useEffect(() => {
    if (!favoritesFailure) return;
    reportMobileActionFailure(favoritesFailure, {
      operation: "podcast.favorites.load",
    });
  }, [favoritesFailure]);
  const selectedPodcastCategory = useMemo(
    () =>
      podcastCategories.find(
        (category) => category.slug === selectedPodcastCategorySlug,
      ) ?? null,
    [podcastCategories, selectedPodcastCategorySlug],
  );
  const isDiscoverySearchMode = searchQuery.trim().length > 0;
  const discoveryItems = isDiscoverySearchMode ? searchResults : trending;
  const discoveryLoading = isDiscoverySearchMode
    ? searchLoading
    : trendingLoading;
  const classifiedSearchInput = classifyPodcastSearchInput(searchInput);
  const discoveryBusy =
    !podcastQueryOptions.enabled || discoveryLoading || isResolvingRssFeed;
  const searchSubmitBusy =
    isResolvingRssFeed ||
    (isDiscoverySearchMode &&
      searchLoading &&
      classifiedSearchInput.kind !== "feed-url" &&
      classifiedSearchInput.kind !== "invalid-feed-url");
  const visibleDiscoveryItems = isResolvingRssFeed ? [] : discoveryItems;
  const discoveryError = isDiscoverySearchMode
    ? searchError || searchPaused
    : trendingError || trendingPaused;
  const discoveryErrorCode = isDiscoverySearchMode
    ? searchErrorCode
    : trendingErrorCode;
  const discoveryErrorMessage = discoveryError
    ? discoveryErrorCode === "discovery_rate_limited"
      ? t("podcast:discovery.rateLimited")
      : t("podcast:discovery.unavailableMessage")
    : null;
  const discoveryTitle = isDiscoverySearchMode
    ? selectedPodcastCategory
      ? t("podcast:discovery.searchResultsIn", {
          category: selectedPodcastCategory.name,
        })
      : t("podcast:discovery.searchResults")
    : selectedPodcastCategory
      ? t("podcast:discovery.trendingIn", {
          category: selectedPodcastCategory.name,
        })
      : t("podcast:discovery.trending");

  const [sortMode, setSortMode] = useState<"favorite-time" | "channel-grouped">(
    "favorite-time",
  );
  const [collapsedFavoriteFeedIds, setCollapsedFavoriteFeedIds] = useState<
    Set<number>
  >(() => new Set());
  const [removingFavorite, setRemovingFavorite] = useState<
    Record<number, boolean>
  >({});
  const [preparingFavoriteDownloads, setPreparingFavoriteDownloads] = useState<
    Record<string, boolean>
  >({});
  const favoriteDownloadRequestsRef = useRef(new Map<string, () => boolean>());
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const playlistsActive = activeTab === "playlists" || playlistModalOpen;
  const {
    playlists,
    setPlaylists,
    load: loadPlaylists,
    loading: playlistsLoading,
    loadFailed: playlistsLoadFailed,
  } = useMobilePodcastPlaylists(Boolean(downloadScopeKey) && playlistsActive);
  const playlistLoadVersion = useRef(0);
  const playlistCoverImageUrls = usePodcastPlaylistCovers(
    playlists,
    playlistsActive ? "online" : "cache-only",
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [playlistTargetEpisodeId, setPlaylistTargetEpisodeId] = useState<
    number | null
  >(null);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  // The retained Library pane must carry its rail through the native page slide,
  // including while Search is selected. Disabling the read withdraws its data.
  const {
    data: recentlyPlayedData,
    isLoading: recentlyPlayedLoading,
    revalidate: revalidateRecentlyPlayed,
    refetch: refetchRecentlyPlayed,
  } = useMobilePodcastRecentlyPlayed(downloadScopeKey);
  const recentlyPlayed = useMemo(
    () => filterRecentlyPlayedItems(recentlyPlayedData ?? []),
    [recentlyPlayedData],
  );
  const libraryLoading = !subscriptionsLoaded && !subscriptionsError;
  // The two reads share one cold-entry placeholder. Once the rail is visible,
  // only an unfinished subscription read needs a separate list loading surface.
  const showLibraryLoadingPlaceholder =
    recentlyPlayed.length === 0 && (recentlyPlayedLoading || libraryLoading);
  const [downloadCoverImageByEpisodeId, setDownloadCoverImageByEpisodeId] =
    useState<Record<number, string>>({});
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const [importStatusText, setImportStatusText] = useState("");
  const [importReport, setImportReport] =
    useState<PodcastSubscriptionImportReport | null>(null);
  const isMountedRef = useRef(true);
  const rssResolveInFlightRef = useRef(false);
  const latestDownloadScopeKeyRef = useRef<string | null>(downloadScopeKey);
  const {
    data: subscriptionAccessCounts = {},
    refetch: loadSubscriptionAccessCounts,
  } = useQuery<PodcastFeedAccessCounts>({
    queryKey: ["podcast", downloadScopeKey, "access-counts"],
    queryFn: getPodcastFeedAccessCounts,
    enabled: Boolean(downloadScopeKey),
    staleTime: Infinity,
  });
  const [subscribingRssUrl, setSubscribingRssUrl] = useState<string | null>(
    null,
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Child repairs run before parent passive effects. The initial empty state
    // needs no reset; do not erase a cover preference repaired on first mount.
    if (latestDownloadScopeKeyRef.current === downloadScopeKey) return;
    latestDownloadScopeKeyRef.current = downloadScopeKey;
    setDownloadCoverImageByEpisodeId({});
    setTranscriptStatus({});
  }, [downloadScopeKey]);

  const upsertEpisodeTranscriptStatus = useCallback(
    (episodeId: number, status: string) => {
      setTranscriptStatus((prev) => ({ ...prev, [episodeId]: status }));
    },
    [],
  );

  const isPodcastHomeActive = useCallback(() => isMountedRef.current, []);

  const { openIntensiveListening } = usePodcastIntensiveListeningAction({
    podcastScopeKey: downloadScopeKey,
    transcriptStatusByEpisodeId: transcriptStatus,
    upsertEpisodeTranscriptStatus,
    isStillActive: isPodcastHomeActive,
  });

  const downloads = useMemo(
    () => selectScopedPodcastDownloads(downloadMap, downloadScopeKey),
    [downloadMap, downloadScopeKey],
  );
  const activeDownloads = useMemo(
    () =>
      selectScopedPodcastActiveDownloads(activeDownloadMap, downloadScopeKey),
    [activeDownloadMap, downloadScopeKey],
  );

  const activeDownloadByEpisodeId = useMemo(
    () => new Map(activeDownloads.map((task) => [task.episodeId, task])),
    [activeDownloads],
  );

  const sortedDownloads = useMemo(
    () => [...downloads].sort((a, b) => b.downloadedAt - a.downloadedAt),
    [downloads],
  );
  const sortedDownloadEpisodeIdsKey = useMemo(
    () => sortedDownloads.map((item) => item.episode.id).join(","),
    [sortedDownloads],
  );

  const sortedByFavoriteTime = useMemo(() => {
    return sortFavoritesByFavoriteTime(favoriteItems);
  }, [favoriteItems]);

  const favoriteEpisodeIdSet = useMemo(
    () => new Set(favoriteItems.map((item) => item.episode.id)),
    [favoriteItems],
  );

  // Favorites depends on download membership, not refreshed artwork/progress.
  // Metadata writes replace download records during playback; rebuilding this
  // set would invalidate every retained favorite row's render callback.
  const downloadedEpisodeIdSet = useMemo(
    () =>
      new Set(
        sortedDownloadEpisodeIdsKey
          ? sortedDownloadEpisodeIdsKey.split(",").map(Number)
          : [],
      ),
    [sortedDownloadEpisodeIdsKey],
  );

  const groupedByFeed = useMemo(() => {
    return groupFavoritesByFeed(favoriteItems, formatter.compare);
  }, [favoriteItems, formatter]);

  const visibleGroupedByFeed = useMemo(
    () =>
      getVisibleFavoriteFeedSections(groupedByFeed, collapsedFavoriteFeedIds),
    [collapsedFavoriteFeedIds, groupedByFeed],
  );

  const toggleFavoriteFeedCollapsed = useCallback((feedId: number) => {
    setCollapsedFavoriteFeedIds((prev) => {
      const next = new Set(prev);
      if (next.has(feedId)) {
        next.delete(feedId);
      } else {
        next.add(feedId);
      }
      return next;
    });
  }, []);

  const applyPlaylistUpdate = useCallback(
    (playlist: PodcastPlaylist) => {
      playlistLoadVersion.current += 1;
      setPlaylists((current) => upsertPodcastPlaylist(current, playlist));
    },
    [setPlaylists],
  );

  const sortedSubscriptions = useMemo(
    () =>
      sortPodcastFeedsByAccessCount(subscriptions, subscriptionAccessCounts),
    [subscriptionAccessCounts, subscriptions],
  );
  const subscribedFeedByRssUrl = useMemo(() => {
    const feedsByRssUrl = new Map<string, PodcastFeed>();
    for (const feed of subscriptions) {
      const rssUrl = feed.rss_url?.trim();
      if (rssUrl) {
        feedsByRssUrl.set(rssUrl, feed);
      }
    }
    return feedsByRssUrl;
  }, [subscriptions]);
  const hasAuthoritativeSubscriptionState =
    subscriptionsLoaded && !subscriptionsError;
  const isDiscoveryItemSubscribed = useCallback(
    (item: PodcastCardItem) => {
      const rssUrl = item.rss_url?.trim();
      const itemState = "is_subscribed" in item && item.is_subscribed === true;
      if (!rssUrl) {
        return itemState;
      }
      if (hasAuthoritativeSubscriptionState) {
        return subscribedFeedByRssUrl.has(rssUrl);
      }
      return itemState || subscribedFeedByRssUrl.has(rssUrl);
    },
    [hasAuthoritativeSubscriptionState, subscribedFeedByRssUrl],
  );

  useFocusEffect(
    useCallback(() => {
      void loadPlaylists();
    }, [loadPlaylists]),
  );

  useFocusEffect(
    useCallback(() => {
      if (activeTab !== "library" || !downloadScopeKey) {
        return;
      }
      void loadSubscriptionAccessCounts();
    }, [activeTab, downloadScopeKey, loadSubscriptionAccessCounts]),
  );

  const refreshDownloadedEpisodeMetadata = useCallback(async () => {
    if (!downloadScopeKey || !sortedDownloadEpisodeIdsKey) {
      return;
    }

    const episodeIds = sortedDownloadEpisodeIdsKey
      .split(",")
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0);
    if (episodeIds.length === 0) {
      return;
    }

    const isCurrent = authService.captureRuntimeGuard();
    try {
      const items = await podcastApi.getEpisodesBatch(episodeIds);
      if (
        !isCurrent() ||
        !isMountedRef.current ||
        latestDownloadScopeKeyRef.current !== downloadScopeKey
      )
        return;
      const hydratedCoverImages = buildDownloadCoverImageMap(
        items,
        resolveAssetUrl,
      );
      if (
        latestDownloadScopeKeyRef.current === downloadScopeKey &&
        Object.keys(hydratedCoverImages).length > 0
      ) {
        setDownloadCoverImageByEpisodeId((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [episodeId, imageUrl] of Object.entries(
            hydratedCoverImages,
          )) {
            const numericEpisodeId = Number(episodeId);
            if (!Number.isFinite(numericEpisodeId)) {
              continue;
            }
            if (next[numericEpisodeId] !== imageUrl) {
              next[numericEpisodeId] = imageUrl;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }

      const store = useDownloadStore.getState();
      for (const item of items) {
        const current = getScopedPodcastDownload(
          store.downloads,
          item.episode.id,
          downloadScopeKey,
        );
        if (!current) continue;
        const nextMetadata = normalizeDownloadEpisodeMetadata(
          item,
          resolveAssetUrl,
        );
        const update: Partial<PodcastEpisode> = {};
        if (
          nextMetadata.image_url &&
          nextMetadata.image_url !== current.episode.image_url?.trim()
        ) {
          update.image_url = nextMetadata.image_url;
        }
        if (
          typeof item.episode.transcript_status === "string" &&
          item.episode.transcript_status !== current.episode.transcript_status
        ) {
          update.transcript_status = item.episode.transcript_status;
        }
        if (Object.keys(update).length > 0) {
          store.updateDownloadEpisode(
            item.episode.id,
            update,
            downloadScopeKey,
          );
        }
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.downloaded_metadata.refresh",
        severity: "warning",
      });
    }
  }, [downloadScopeKey, sortedDownloadEpisodeIdsKey]);

  useEffect(() => {
    void refreshDownloadedEpisodeMetadata();
  }, [refreshDownloadedEpisodeMetadata]);

  useFocusEffect(
    useCallback(() => {
      if (activeTab !== "downloads") {
        return;
      }
      void refreshDownloadedEpisodeMetadata();
    }, [activeTab, refreshDownloadedEpisodeMetadata]),
  );

  useFocusEffect(
    useCallback(() => {
      if (activeTab !== "library" || !downloadScopeKey) {
        return;
      }
      void revalidateRecentlyPlayed();
    }, [activeTab, downloadScopeKey, revalidateRecentlyPlayed]),
  );

  const handleRefreshLibrary = useCallback(() => {
    void refetch();
    void refetchRecentlyPlayed();
    void loadSubscriptionAccessCounts();
  }, [refetchRecentlyPlayed, loadSubscriptionAccessCounts, refetch]);

  const cardWidth = Math.max(150, (viewportWidth - 32 - 8) / 2);

  // Route params select an entry tab; in-hub paging is local state. Writing each
  // swipe back to the router creates delayed echoes that can undo a newer swipe.
  const switchTab = useCallback((tab: PodcastTopTab) => {
    setActiveTab(tab);
    setTabNavigationRequest({ tab });
  }, []);

  const openFeed = useCallback(
    (item: PodcastCardItem) => {
      if ("id" in item && typeof item.id === "number") {
        router.push(
          mobileRoutes.podcastFeed(item.id, { title: item.title }) as never,
        );
        return;
      }

      const rssUrl = item.rss_url?.trim();
      const subscribedFeed = rssUrl
        ? subscribedFeedByRssUrl.get(rssUrl)
        : undefined;
      if (subscribedFeed) {
        router.push(
          mobileRoutes.podcastFeed(subscribedFeed.id, {
            title: subscribedFeed.title,
          }) as never,
        );
        return;
      }
      if (rssUrl) {
        router.push(`/podcast/preview?rss_url=${encodeURIComponent(rssUrl)}`);
      }
    },
    [router, subscribedFeedByRssUrl],
  );

  const handleDiscoverySubscribe = useCallback(
    async (item: PodcastCardItem) => {
      const rssUrl = item.rss_url?.trim();
      if (!rssUrl) {
        showNativeNotice({
          title: describeMessage("podcast:subscription.unavailableTitle"),
          message: describeMessage("podcast:subscription.missingLink"),
          tone: "warning",
        });
        return;
      }
      if (subscribingRssUrl || isSubscribing) {
        return;
      }

      const current = authService.captureRuntimeGuard();
      setSubscribingRssUrl(rssUrl);
      try {
        await subscribe(rssUrl);
        playMobileHaptic("selection", current);
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.subscription.subscribe",
        });
        void showNativeAlert({
          title: describeMessage("podcast:subscription.notAddedTitle"),
          message: getPodcastSubscriptionErrorMessage(error, "subscribe", t),
        });
      } finally {
        setSubscribingRssUrl(null);
      }
    },
    [isSubscribing, subscribe, subscribingRssUrl, t],
  );

  const renderDiscoveryItem = useCallback(
    ({ item }: { item: PodcastCardItem }) => {
      const rssUrl = item.rss_url?.trim() || "";
      return (
        <PodcastDiscoveryCard
          item={item}
          width={cardWidth}
          onPress={openFeed}
          onSubscribePress={handleDiscoverySubscribe}
          isSubscribed={isDiscoveryItemSubscribed(item)}
          isSubscriptionPending={
            Boolean(rssUrl) && subscribingRssUrl === rssUrl
          }
          isSubscriptionDisabled={Boolean(subscribingRssUrl) || isSubscribing}
        />
      );
    },
    [
      cardWidth,
      handleDiscoverySubscribe,
      isDiscoveryItemSubscribed,
      isSubscribing,
      openFeed,
      subscribingRssUrl,
    ],
  );

  const handleLibraryFeedUnsubscribe = useCallback(
    async (feed: PodcastFeed) => {
      const confirmed = await confirmNativeDialog({
        title: describeMessage("podcast:subscription.confirmTitle"),
        message: describeMessage("podcast:subscription.confirmMessage", {
          title: feed.title,
        }),
        confirmLabel: describeMessage("podcast:actions.unsubscribe"),
        role: "destructive",
      });
      if (!confirmed) return;

      const current = authService.captureRuntimeGuard();
      try {
        await unsubscribe(feed.id, feed.title);
        playMobileHaptic("selection", current);
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.subscription.unsubscribe",
        });
        void showNativeAlert({
          title: describeMessage("podcast:subscription.notRemovedTitle"),
          message: getPodcastSubscriptionErrorMessage(error, "unsubscribe", t),
        });
      }
    },
    [t, unsubscribe],
  );

  const handlePlay = useCallback(
    (
      episodeId: number,
      sourceType: Exclude<PodcastTopTab, "playlists"> = "library",
      artworkPreview?: string,
    ) => {
      router.push({
        pathname: "/podcast/player",
        params: {
          episodeId: episodeId.toString(),
          ...(artworkPreview ? { artworkPreview } : {}),
          ...(sourceType
            ? {
                sourceType,
                sourceName: formatTopTabLabel(sourceType, t),
              }
            : {}),
        },
      });
    },
    [router, t],
  );

  const handleDeleteDownload = useCallback(async (episodeId: number) => {
    await downloadService.deleteDownload(episodeId);
  }, []);

  const handleConfirmDeleteDownload = useCallback(
    (episodeId: number, episodeTitle: string) => {
      void confirmPodcastDownloadDeletion({
        episodeTitle,
        onConfirm: () => {
          void downloadService.deleteDownload(episodeId);
        },
      });
    },
    [],
  );

  const handleCancelDownload = useCallback(async (episodeId: number) => {
    await downloadService.cancelDownload(episodeId);
  }, []);

  const handleRetryDownload = useCallback(async (episodeId: number) => {
    await downloadService.retryDownload(episodeId, true);
  }, []);

  const handleToggleFavorite = useCallback(
    async (episodeId: number, nextFavorite: boolean) => {
      const current = authService.captureRuntimeGuard();
      try {
        setRemovingFavorite((prev) => ({ ...prev, [episodeId]: true }));
        if (nextFavorite) {
          await addFavorite(episodeId);
        } else {
          await removeFavorite(episodeId);
        }
        playMobileHaptic("selection", current);
      } catch (error) {
        playMobileHaptic("error", current);
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:favorite.notUpdatedTitle",
              ),
              messageDescriptor: describeMessage(
                nextFavorite
                  ? "podcast:favorite.addFailedMessage"
                  : "podcast:favorite.removeFailedMessage",
              ),
            },
            { operation: "podcast.favorite.update" },
          ),
        );
      } finally {
        setRemovingFavorite((prev) => ({ ...prev, [episodeId]: false }));
      }
    },
    [addFavorite, removeFavorite],
  );

  const handleAddToPlaylist = useCallback(
    async (episodeId: number) => {
      setPlaylistTargetEpisodeId(episodeId);
      setPlaylistFeedback(null);
      const version = ++playlistLoadVersion.current;
      const isCurrentRuntime = authService.captureRuntimeGuard();
      try {
        const data = await getPlaylists();
        if (!isCurrentRuntime() || version !== playlistLoadVersion.current)
          return;
        setPlaylists((current) => reconcilePodcastPlaylists(current, data));
        setPlaylistModalOpen(true);
      } catch (error) {
        if (!isCurrentRuntime() || version !== playlistLoadVersion.current)
          return;
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:playlists.unavailableTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:playlists.unavailableMessage",
              ),
            },
            { operation: "podcast.playlists.load_for_episode" },
          ),
        );
      }
    },
    [setPlaylists],
  );

  const handleSelectPlaylist = async (
    playlistId: string,
    shouldInclude: boolean,
  ) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    try {
      setPlaylistSaving(true);
      setPlaylistFeedback(null);
      const updatedPlaylist = shouldInclude
        ? await addEpisodeToPlaylist(playlistId, playlistTargetEpisodeId)
        : await removeEpisodeFromPlaylist(playlistId, playlistTargetEpisodeId);
      if (!isCurrentRuntime()) return;
      playMobileHaptic("selection", isCurrentRuntime);
      applyPlaylistUpdate(updatedPlaylist);
    } catch (error) {
      if (!isCurrentRuntime()) return;
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              shouldInclude
                ? "podcast:playlists.episodeNotAddedTitle"
                : "podcast:playlists.detail.episodeNotRemovedTitle",
            ),
            messageDescriptor: describeMessage(
              shouldInclude
                ? "podcast:playlists.episodeNotAddedMessage"
                : "podcast:playlists.detail.episodeNotRemovedMessage",
            ),
          },
          {
            operation: shouldInclude
              ? "podcast.playlist.episode_add"
              : "podcast.playlist.episode_remove",
          },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleCreatePlaylistFromModal = async (name: string) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    try {
      setPlaylistSaving(true);
      const playlist = await createPlaylistWithEpisode(
        name,
        playlistTargetEpisodeId,
      );
      if (!isCurrentRuntime()) return;
      applyPlaylistUpdate(playlist);
      setPlaylistFeedback(null);
    } catch (error) {
      if (!isCurrentRuntime()) return;
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:playlists.notCreatedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.notCreatedMessage",
            ),
          },
          { operation: "podcast.playlist.create_with_episode" },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleOpenIntensive = useCallback(
    (episode: PodcastEpisode) => {
      void openIntensiveListening(episode);
    },
    [openIntensiveListening],
  );

  const handleCreatePlaylist = async (name: string) => {
    const isCurrentRuntime = authService.captureRuntimeGuard();
    const playlist = await createPlaylist(name);
    if (!isCurrentRuntime()) return;
    applyPlaylistUpdate(playlist);
    router.push(`/podcast/playlist/${playlist.id}`);
  };

  const handleDeletePlaylist = useCallback(
    async (playlist: PodcastPlaylist) => {
      const isCurrentRuntime = authService.captureRuntimeGuard();
      try {
        await deletePlaylist(playlist.id, playlist.name);
        if (!isCurrentRuntime()) return;
        playlistLoadVersion.current += 1;
        setPlaylists((current) =>
          current.filter((item) => item.id !== playlist.id),
        );
      } catch (error) {
        if (!isCurrentRuntime()) return;
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:playlists.notDeletedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:playlists.notDeletedMessage",
              ),
            },
            { operation: "podcast.playlist.delete" },
          ),
        );
      }
    },
    [setPlaylists],
  );

  const handleExportOpml = useCallback(async () => {
    setExporting(true);
    try {
      const xml = await podcastApi.exportOPMLText();
      const fileUri = `${cacheDirectory || ""}podcasts-export.opml`;
      await writeAsStringAsync(fileUri, xml, {
        encoding: EncodingType.UTF8,
      });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: "text/xml",
          dialogTitle: t("podcast:actions.shareSubscriptions"),
        });
      } else {
        showNativeNotice({
          title: describeMessage("podcast:export.sharingUnavailableTitle"),
          message: describeMessage("podcast:export.sharingUnavailableMessage"),
          tone: "warning",
          durationMs: 6000,
        });
      }
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage("podcast:export.failedTitle"),
            messageDescriptor: describeMessage("podcast:export.failedMessage"),
          },
          { operation: "podcast.subscriptions.export" },
        ),
      );
    } finally {
      setExporting(false);
    }
  }, [t]);

  const handleImportOpml = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["text/xml", "application/xml", "text/x-opml"],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets?.[0]?.uri) {
        return;
      }

      const asset = result.assets[0];
      setImporting(true);
      setImportStatusText(t("podcast:import.importing"));
      const outcome = await performPodcastSubscriptionImport({
        asset,
        importFile: podcastApi.importOPMLFromFile,
        refreshLibrary: refetch,
        refreshPlaylists: loadPlaylists,
      });

      if (outcome.status === "failed") {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            outcome.failure,
            PODCAST_SUBSCRIPTION_IMPORT_FAILED_FEEDBACK,
            { operation: "podcast.subscriptions.import" },
          ),
        );
        return;
      }

      const { report } = outcome;
      podcastActivity.subscriptionsImported({
        sourceId: "mobile:podcast-opml",
        resource: {
          type: "podcast_subscription_collection",
          id: "subscriptions",
          title: t("podcast:import.importingA11y"),
        },
        imported: report.imported,
        skipped: report.skipped,
        failed: report.failed,
        total: report.total,
      });
      setImportReport(report);
      if (report.failed > 0) {
        reportMobileActionFailure(
          { code: "podcast_import_partial_failure" },
          {
            operation: "podcast.subscriptions.import",
            severity: "warning",
          },
        );
      }
      if (outcome.refreshFailure) {
        reportMobileActionFailure(outcome.refreshFailure, {
          operation: "podcast.subscriptions.refresh_after_import",
          severity: "warning",
        });
        showNativeNotice(PODCAST_SUBSCRIPTION_REFRESH_AFTER_IMPORT_NOTICE);
      }
      setImportStatusText(t("podcast:import.completeShort"));
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          PODCAST_SUBSCRIPTION_IMPORT_INTERRUPTED_FEEDBACK,
          { operation: "podcast.subscriptions.import" },
        ),
      );
    } finally {
      setImporting(false);
      setImportStatusText("");
    }
  }, [loadPlaylists, refetch, t]);

  const handleSubmitSearch = useCallback(async () => {
    Keyboard.dismiss();
    const input = classifyPodcastSearchInput(searchInput);

    if (input.kind === "empty") {
      setSearchQuery("");
      return;
    }

    if (input.kind === "query") {
      setSearchQuery(input.query);
      return;
    }

    if (input.kind === "invalid-feed-url") {
      void showNativeAlert({
        title: describeMessage("podcast:feed.invalidLinkTitle"),
        message: describeMessage("podcast:feed.invalidLinkMessage"),
      });
      return;
    }

    if (rssResolveInFlightRef.current) return;
    rssResolveInFlightRef.current = true;
    setSearchQuery("");
    setIsResolvingRssFeed(true);
    try {
      const detail = await podcastApi.preview(input.rssUrl);
      if (!isMountedRef.current) return;
      router.push(
        mobileRoutes.podcastFeed(detail.feed.id, {
          title: detail.feed.title,
        }) as never,
      );
    } catch (error) {
      if (isMountedRef.current) {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage("podcast:feed.openFailedTitle"),
              messageDescriptor: describeMessage(
                "podcast:feed.openFailedMessage",
              ),
            },
            { operation: "podcast.feed.preview" },
          ),
        );
      }
    } finally {
      rssResolveInFlightRef.current = false;
      if (isMountedRef.current) {
        setIsResolvingRssFeed(false);
      }
    }
  }, [router, searchInput]);

  const downloadFavoriteEpisode = useCallback(
    async (episodeId: number) => {
      if (!downloadScopeKey) return;
      const requestKey = `${downloadScopeKey}:${episodeId}`;
      if (favoriteDownloadRequestsRef.current.get(requestKey)?.()) return;
      const isCurrent = authService.captureRuntimeGuard();
      favoriteDownloadRequestsRef.current.set(requestKey, isCurrent);
      // Metadata resolution precedes the shared transfer task. Acknowledge the tap
      // now, then let the account-scoped download store own progress and completion.
      setPreparingFavoriteDownloads((previous) => ({
        ...previous,
        [requestKey]: true,
      }));
      try {
        const episode = await resolvePodcastReadAction(episodeId, {
          expectedScope: getMobileClientCache().getScope(),
          allowDownloadedAudio: false,
          signal: new AbortController().signal,
        });
        if (isCurrent()) await downloadService.downloadEpisode(episode, true);
      } catch (error) {
        if (!isCurrent()) return;
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage(
                "podcast:player.download.failedTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:player.download.failedMessage",
              ),
            },
            { operation: "podcast.favorite.download" },
          ),
        );
      } finally {
        if (favoriteDownloadRequestsRef.current.get(requestKey) === isCurrent) {
          favoriteDownloadRequestsRef.current.delete(requestKey);
          if (isMountedRef.current) {
            setPreparingFavoriteDownloads((previous) => {
              const next = { ...previous };
              delete next[requestKey];
              return next;
            });
          }
        }
      }
    },
    [downloadScopeKey],
  );

  const renderFavoriteEpisodeRow = useCallback(
    (item: PodcastFavoriteItem, showFeedTitle: boolean) => {
      const episodeId = item.episode.id;
      const isOffline = downloadedEpisodeIdSet.has(episodeId);
      const activeDownload = activeDownloadByEpisodeId.get(episodeId);
      const preparingDownload =
        preparingFavoriteDownloads[`${downloadScopeKey}:${episodeId}`];
      const episodeWithFeedArtwork = withFeedImageFallback(
        item.episode,
        resolvePodcastArtworkImageUrl(item.feed, resolveAssetUrl),
      );

      return (
        <PodcastHomeFavoritePlaybackRow
          episodeId={episodeId}
          artworkUris={resolvePodcastEpisodeArtworkImageUrls(
            item.episode,
            item.feed,
            resolveAssetUrl,
          )}
          favoriteBusy={Boolean(removingFavorite[episodeId])}
          feedTitle={showFeedTitle ? item.feed.title : undefined}
          isOffline={isOffline}
          downloadStatus={
            activeDownload?.status ??
            (preparingDownload ? "pending" : undefined)
          }
          downloadProgress={activeDownload?.progress}
          transcriptStatus={
            transcriptStatus[episodeId] ?? item.episode.transcript_status
          }
          onAddToPlaylist={() => void handleAddToPlaylist(episodeId)}
          onOpenIntensive={() => handleOpenIntensive(episodeWithFeedArtwork)}
          onPress={(preview) => handlePlay(episodeId, "favorites", preview)}
          onRemoveFavorite={() => void handleToggleFavorite(episodeId, false)}
          onToggleDownload={() => {
            if (isOffline) {
              void handleDeleteDownload(episodeId);
            } else if (
              activeDownload?.status === "error" ||
              activeDownload?.status === "paused"
            ) {
              void handleRetryDownload(episodeId);
            } else if (!activeDownload && !preparingDownload) {
              void downloadFavoriteEpisode(episodeId);
            }
          }}
          testID={`favorite-episode-row-${episodeId}`}
          title={item.episode.title}
        />
      );
    },
    [
      activeDownloadByEpisodeId,
      downloadedEpisodeIdSet,
      downloadFavoriteEpisode,
      downloadScopeKey,
      handleAddToPlaylist,
      handleDeleteDownload,
      handleOpenIntensive,
      handlePlay,
      handleToggleFavorite,
      handleRetryDownload,
      preparingFavoriteDownloads,
      removingFavorite,
      transcriptStatus,
    ],
  );

  const tabs = useMemo(
    () =>
      topTabMeta.map((tab) => ({
        ...tab,
        label: formatTopTabLabel(tab.key, t),
      })),
    [t],
  );
  // Cache each pane by its own data/actions, not the pager's selected tab.
  // Selection must never reconstruct every retained offscreen list.
  const pages = {
    library: useMemo(
      () => (
        <View className="flex-1 px-4 pt-4">
          <FlatList
            key="podcast-library-grid"
            // With two columns these limits count rows, not individual covers.
            // Start with six cards and add one row at a time so offscreen image
            // mounts don't hold up the visible covers' display callbacks.
            initialNumToRender={3}
            maxToRenderPerBatch={1}
            windowSize={3}
            data={sortedSubscriptions}
            numColumns={2}
            keyExtractor={(item) => item.id.toString()}
            columnWrapperStyle={themedStyles.libraryColumnWrapper}
            contentContainerStyle={themedStyles.libraryListContent}
            showsVerticalScrollIndicator={false}
            ListHeaderComponent={
              <>
                <View className="mb-3 flex-row items-center justify-between">
                  <Text className="text-text-muted text-xs">
                    {t("podcast:counts.subscription", {
                      count: subscriptions.length,
                      formattedCount: formatter.formatNumber(
                        subscriptions.length,
                      ),
                    })}
                  </Text>
                  <View className="flex-row items-center">
                    <IconButton
                      accessibilityLabel={t("podcast:actions.refreshLibrary")}
                      onPress={handleRefreshLibrary}
                      className="mr-2"
                      style={themedStyles.libraryToolbarButton}
                      icon={<RefreshCw size={14} color={colors.text.muted} />}
                    />
                    <IconButton
                      accessibilityLabel={t(
                        "podcast:actions.importSubscriptions",
                      )}
                      onPress={handleImportOpml}
                      disabled={importing}
                      className="mr-2"
                      style={themedStyles.libraryToolbarButton}
                      icon={<Upload size={14} color={colors.text.muted} />}
                    />
                    <IconButton
                      accessibilityLabel={t(
                        "podcast:actions.exportSubscriptions",
                      )}
                      onPress={handleExportOpml}
                      disabled={exporting}
                      style={themedStyles.libraryToolbarButton}
                      icon={
                        exporting ? (
                          <ActivityIndicator
                            size="small"
                            color={colors.text.muted}
                          />
                        ) : (
                          <Download size={14} color={colors.text.muted} />
                        )
                      }
                    />
                  </View>
                </View>

                {showLibraryLoadingPlaceholder ? (
                  <View
                    accessible
                    style={themedStyles.continuePlaceholder}
                    accessibilityRole="progressbar"
                    accessibilityLabel={t(
                      libraryLoading
                        ? "podcast:library.loading"
                        : "podcast:continueListening.loading",
                    )}
                  >
                    <ActivityIndicator
                      accessible={false}
                      color={colors.text.muted}
                    />
                  </View>
                ) : null}
                {recentlyPlayed.length > 0 ? (
                  <View className="mb-5">
                    <View className="mb-2 flex-row items-center">
                      <Clock size={13} color={colors.text.primary} />
                      <Text className="ml-2 text-text-muted text-xs font-bold uppercase">
                        {t("podcast:continueListening.title")}
                      </Text>
                    </View>

                    <GestureScrollView
                      testID="podcast-continue-listening-rail"
                      horizontal
                      // Own horizontal drags even at an edge, but leave taps
                      // available to the episode cards until a drag begins.
                      disallowInterruption
                      shouldActivateOnStart={false}
                      nestedScrollEnabled
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ paddingEnd: 4 }}
                    >
                      {recentlyPlayed.map((item) => {
                        const position = item.episode.position_seconds || 0;
                        const duration = item.episode.duration_seconds || 0;
                        const progress = getRecentlyPlayedProgressPercent(
                          item.episode,
                        );
                        const remaining = Math.max(0, duration - position);

                        return (
                          <TouchableOpacity
                            key={`${item.feed.id}-${item.episode.id}`}
                            onPress={() => handlePlay(item.episode.id)}
                            className="mr-3 w-36 overflow-hidden rounded-xl border bg-surface-card"
                            style={surfaces.card}
                          >
                            <View
                              className="relative"
                              style={{ aspectRatio: 1 }}
                            >
                              <PodcastArtworkImage
                                uris={mergeArtworkImageUrls(
                                  resolvePodcastArtworkImageUrls(
                                    item.episode,
                                    resolveAssetUrl,
                                  ),
                                  resolvePodcastArtworkImageUrls(
                                    item.feed,
                                    resolveAssetUrl,
                                  ),
                                )}
                                className="h-full w-full"
                                revealOnDisplay
                              />
                              <View
                                className="absolute inset-0"
                                style={themedStyles.recentlyPlayedOverlay}
                              />
                              <View
                                className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden"
                                style={themedStyles.recentlyPlayedProgressTrack}
                              >
                                <View
                                  className="h-full bg-action-primary-bg"
                                  style={{
                                    width: `${Math.max(3, progress)}%`,
                                  }}
                                />
                              </View>
                            </View>

                            <View className="p-2.5">
                              <Text
                                className="text-text-primary text-xs font-semibold"
                                numberOfLines={2}
                              >
                                {item.episode.title}
                              </Text>
                              <Text
                                className="mt-0.5 text-text-muted text-[10px]"
                                numberOfLines={1}
                              >
                                {item.feed.title}
                              </Text>
                              <Text className="mt-1 text-action-primary-bg text-[10px] font-mono uppercase">
                                {remaining > 0
                                  ? t("podcast:status.remaining", {
                                      time: formatClockTime(remaining),
                                    })
                                  : t("podcast:status.completed")}
                              </Text>
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </GestureScrollView>
                  </View>
                ) : null}
              </>
            }
            ListEmptyComponent={
              libraryLoading ? (
                showLibraryLoadingPlaceholder ? null : (
                  <View
                    accessible
                    accessibilityRole="progressbar"
                    accessibilityLabel={t("podcast:library.loading")}
                    className="items-center py-10"
                  >
                    <ActivityIndicator
                      accessible={false}
                      color={colors.text.primary}
                    />
                  </View>
                )
              ) : subscriptionsError ? (
                <SurfaceCard className="items-center px-5 py-10">
                  <Text
                    accessibilityRole="header"
                    className="text-text-primary text-xl font-bold"
                  >
                    {t("podcast:library.unavailableTitle")}
                  </Text>
                  <Text className="mt-2 text-center text-text-secondary text-sm">
                    {t("podcast:library.unavailableMessage")}
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                    onPress={() => void refetch()}
                  >
                    <View className="flex-row items-center">
                      <RefreshCw size={14} color={colors.text.inverse} />
                      <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">
                        {t("podcast:actions.tryAgain")}
                      </Text>
                    </View>
                  </TouchableOpacity>
                </SurfaceCard>
              ) : (
                <SurfaceCard className="items-center px-5 py-10">
                  <View
                    className="rounded-2xl p-4"
                    style={themedStyles.emptyIconSurface}
                  >
                    <Rss size={34} color={colors.text.primary} />
                  </View>
                  <Text className="mt-4 text-text-primary text-xl font-bold">
                    {t("podcast:library.emptyTitle")}
                  </Text>
                  <Text className="mt-2 text-center text-text-secondary text-sm">
                    {t("podcast:library.emptyMessage")}
                  </Text>
                  <TouchableOpacity
                    className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                    onPress={() => switchTab("search")}
                  >
                    <View className="flex-row items-center">
                      <Search size={14} color={colors.text.inverse} />
                      <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">
                        {t("podcast:actions.findPodcasts")}
                      </Text>
                    </View>
                  </TouchableOpacity>
                </SurfaceCard>
              )
            }
            renderItem={({ item }) => (
              <LibraryFeedCard
                item={item}
                onPress={() => openFeed(item)}
                onUnsubscribePress={() => handleLibraryFeedUnsubscribe(item)}
                width={cardWidth}
              />
            )}
          />
        </View>
      ),
      [
        cardWidth,
        colors,
        exporting,
        formatter,
        handleExportOpml,
        handleImportOpml,
        handleLibraryFeedUnsubscribe,
        handlePlay,
        handleRefreshLibrary,
        importing,
        libraryLoading,
        openFeed,
        recentlyPlayed,
        refetch,
        showLibraryLoadingPlaceholder,
        sortedSubscriptions,
        subscriptions,
        subscriptionsError,
        surfaces,
        switchTab,
        t,
        themedStyles,
      ],
    ),
    search: useMemo(
      () => (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-6 flex-row items-center">
            <SearchInput
              className="flex-1 rounded-2xl px-4 py-0"
              style={themedStyles.discoverySearchField}
              testID="podcast-search-field"
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder={t("podcast:discovery.searchPlaceholder")}
              onSubmitEditing={() => {
                void handleSubmitSearch();
              }}
            />
            <IconButton
              accessibilityLabel={t("podcast:discovery.searchA11y")}
              onPress={() => {
                void handleSubmitSearch();
              }}
              disabled={searchSubmitBusy}
              className="ml-3"
              style={themedStyles.discoverySearchButton}
              icon={
                searchSubmitBusy ? (
                  <ActivityIndicator size="small" color={colors.text.inverse} />
                ) : (
                  <Search size={18} color={colors.text.inverse} />
                )
              }
            />
          </View>

          {podcastCategories.length > 0 ? (
            <View className="mb-6">
              <ScrollView
                testID="podcast-discovery-categories"
                horizontal
                nestedScrollEnabled
                directionalLockEnabled
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={themedStyles.discoveryCategoryContent}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    selected: selectedPodcastCategorySlug === null,
                  }}
                  onPress={() => setSelectedPodcastCategorySlug(null)}
                  className="rounded-full border px-3 py-1.5"
                  style={
                    selectedPodcastCategorySlug === null
                      ? themedStyles.discoveryCategoryActive
                      : themedStyles.discoveryCategoryInactive
                  }
                >
                  <Text
                    className={`text-xs font-bold uppercase ${
                      selectedPodcastCategorySlug === null
                        ? "text-text-inverse"
                        : "text-text-secondary"
                    }`}
                  >
                    {t("podcast:discovery.allCategories")}
                  </Text>
                </Pressable>
                {podcastCategories.map((category) => {
                  const active = selectedPodcastCategorySlug === category.slug;
                  return (
                    <Pressable
                      key={category.slug}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() =>
                        setSelectedPodcastCategorySlug(category.slug)
                      }
                      className="rounded-full border px-3 py-1.5"
                      style={
                        active
                          ? themedStyles.discoveryCategoryActive
                          : themedStyles.discoveryCategoryInactive
                      }
                    >
                      <Text
                        className={`text-xs font-bold uppercase ${
                          active ? "text-text-inverse" : "text-text-secondary"
                        }`}
                      >
                        {category.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}

          <FlatList
            testID="podcast-discovery-list"
            initialNumToRender={6}
            maxToRenderPerBatch={4}
            windowSize={5}
            key={
              isResolvingRssFeed
                ? "rss-resolving"
                : isDiscoverySearchMode
                  ? "search-results"
                  : "search-trending"
            }
            data={visibleDiscoveryItems}
            numColumns={2}
            columnWrapperStyle={themedStyles.libraryColumnWrapper}
            keyExtractor={(item) => `rss-${item.rss_url}`}
            renderItem={renderDiscoveryItem}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={themedStyles.libraryListContent}
            ListHeaderComponent={
              visibleDiscoveryItems.length > 0 && !discoveryBusy ? (
                <View className="mb-5 flex-row items-center">
                  <View className="mr-3 h-8 w-1.5 rounded-full bg-action-primary-bg" />
                  <Text className="text-text-primary text-xl font-bold font-serif">
                    {discoveryTitle}
                  </Text>
                </View>
              ) : null
            }
            ListEmptyComponent={
              discoveryBusy ? (
                <View
                  accessible
                  accessibilityRole="progressbar"
                  accessibilityLabel={
                    isResolvingRssFeed
                      ? t("podcast:discovery.openingA11y")
                      : t("podcast:discovery.searchingA11y")
                  }
                  className="items-center py-12"
                >
                  <ActivityIndicator
                    size="large"
                    color={colors.action.primaryBg}
                  />
                  <Text className="mt-3 text-text-muted text-xs font-mono uppercase">
                    {isResolvingRssFeed
                      ? t("podcast:discovery.opening")
                      : t("podcast:discovery.searching")}
                  </Text>
                </View>
              ) : discoveryErrorMessage ? (
                <View
                  className="items-center rounded-2xl px-4 py-12"
                  style={themedStyles.discoveryEmptyState}
                >
                  <Text
                    accessibilityRole="header"
                    className="text-center text-text-primary text-base font-semibold"
                  >
                    {t("podcast:discovery.unavailableTitle")}
                  </Text>
                  <Text
                    accessibilityRole="alert"
                    className="mt-2 text-center text-text-muted text-sm"
                  >
                    {discoveryErrorMessage}
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                    onPress={() => {
                      refreshMobileQueryConnectivity();
                      void (isDiscoverySearchMode
                        ? refetchSearch()
                        : refetchTrending());
                    }}
                  >
                    <Text className="text-text-inverse text-[11px] font-bold uppercase">
                      {t("podcast:actions.tryAgain")}
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View
                  className="items-center rounded-2xl px-4 py-12"
                  style={themedStyles.discoveryEmptyState}
                >
                  <Text className="text-center text-text-muted text-sm">
                    {isDiscoverySearchMode
                      ? t("podcast:discovery.noResultsFor", {
                          query: searchQuery,
                        })
                      : t("podcast:discovery.noResults")}
                  </Text>
                </View>
              )
            }
          />
        </View>
      ),
      [
        colors,
        discoveryBusy,
        discoveryErrorMessage,
        discoveryTitle,
        handleSubmitSearch,
        isDiscoverySearchMode,
        isResolvingRssFeed,
        podcastCategories,
        refetchSearch,
        refetchTrending,
        renderDiscoveryItem,
        searchInput,
        searchQuery,
        searchSubmitBusy,
        selectedPodcastCategorySlug,
        t,
        themedStyles,
        visibleDiscoveryItems,
      ],
    ),
    downloads: useMemo(
      () => (
        <View className="flex-1 px-4 pt-4">
          <FlatList
            testID="podcast-downloads-list"
            showsVerticalScrollIndicator={false}
            initialNumToRender={2}
            maxToRenderPerBatch={2}
            windowSize={5}
            data={sortedDownloads}
            keyExtractor={(item) => item.episode.id.toString()}
            contentContainerStyle={themedStyles.libraryListContent}
            ListHeaderComponent={
              activeDownloads.length > 0 ? (
                <View className="mb-4">
                  <Text className="mb-2 text-text-muted text-xs font-bold uppercase">
                    {t("podcast:status.inProgress")}
                  </Text>
                  {activeDownloads.some((item) => item.status === "error") ? (
                    <Text className="mb-2 text-text-muted text-xs">
                      {t("podcast:downloads.failedNotSaved")}
                    </Text>
                  ) : null}
                  {activeDownloads.map((item) => (
                    <PodcastDownloadTaskRow
                      key={item.episodeId}
                      testID={`podcast-download-task-${item.episodeId}`}
                      title={
                        item.episode?.title ||
                        t("podcast:labels.episodeFallback", {
                          id: formatter.formatNumber(item.episodeId),
                        })
                      }
                      artworkUris={resolvePodcastArtworkImageUrls(
                        item.episode,
                        resolveAssetUrl,
                      )}
                      status={item.status}
                      errorCode={item.error}
                      progress={item.progress || 0}
                      onRetry={() => handleRetryDownload(item.episodeId)}
                      onCancel={() => handleCancelDownload(item.episodeId)}
                    />
                  ))}
                </View>
              ) : null
            }
            ListEmptyComponent={
              !downloadScopeKey ? (
                <View
                  accessible
                  accessibilityRole="progressbar"
                  accessibilityLabel={t("podcast:downloads.loading")}
                  className="mt-10 items-center"
                >
                  <ActivityIndicator color={colors.action.primaryBg} />
                  <Text className="mt-3 text-text-muted text-sm">
                    {t("podcast:downloads.loading")}
                  </Text>
                </View>
              ) : (
                <View className="mt-10 items-center">
                  <Text className="text-text-muted text-sm">
                    {t("podcast:downloads.emptyTitle")}
                  </Text>
                </View>
              )
            }
            renderItem={({ item }) => {
              const isFavorite = favoriteEpisodeIdSet.has(item.episode.id);
              const isFinished = !!item.episode.is_finished;
              const coverImageUrls = resolveDownloadedEpisodeCoverImageUrls(
                item.episode.image_url,
                downloadCoverImageByEpisodeId[item.episode.id],
                CARD_IMAGE_PLACEHOLDER,
                resolveAssetUrl,
              );

              return (
                <PodcastHomeDownloadedPlaybackRow
                  episode={item.episode}
                  title={item.episode.title}
                  metadata={`${formatter.formatFileSize(item.size)} • ${formatter.formatDuration(
                    item.episode.duration_seconds || 0,
                    { maxUnits: 2, unitDisplay: "short" },
                  )}`}
                  artworkUris={coverImageUrls}
                  isFinished={isFinished}
                  transcriptStatus={
                    transcriptStatus[item.episode.id] ??
                    item.episode.transcript_status
                  }
                  isFavorite={isFavorite}
                  favoriteBusy={Boolean(removingFavorite[item.episode.id])}
                  testID={`downloaded-episode-row-${item.episode.id}`}
                  onPress={(preview) =>
                    handlePlay(item.episode.id, "downloads", preview)
                  }
                  onToggleFavorite={() =>
                    void handleToggleFavorite(item.episode.id, !isFavorite)
                  }
                  onAddToPlaylist={() =>
                    void handleAddToPlaylist(item.episode.id)
                  }
                  onOpenIntensive={() => handleOpenIntensive(item.episode)}
                  onDelete={() =>
                    handleConfirmDeleteDownload(
                      item.episode.id,
                      item.episode.title,
                    )
                  }
                />
              );
            }}
          />
        </View>
      ),
      [
        activeDownloads,
        colors,
        downloadCoverImageByEpisodeId,
        downloadScopeKey,
        favoriteEpisodeIdSet,
        formatter,
        handleAddToPlaylist,
        handleCancelDownload,
        handleConfirmDeleteDownload,
        handleOpenIntensive,
        handlePlay,
        handleRetryDownload,
        handleToggleFavorite,
        removingFavorite,
        sortedDownloads,
        t,
        themedStyles,
        transcriptStatus,
      ],
    ),
    favorites: useMemo(
      () => (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-3 flex-row gap-2">
            <TouchableOpacity
              accessibilityLabel={t("podcast:favorites.sortByTime")}
              accessibilityRole="button"
              accessibilityState={{
                selected: sortMode === "favorite-time",
              }}
              onPress={() => setSortMode("favorite-time")}
              style={[
                themedStyles.sortChip,
                sortMode === "favorite-time"
                  ? themedStyles.sortChipActive
                  : themedStyles.sortChipInactive,
              ]}
            >
              <Text
                className={`text-xs ${sortMode === "favorite-time" ? "text-action-primary-bg" : "text-text-muted"}`}
              >
                {t("podcast:favorites.sortByTime")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel={t("podcast:favorites.groupByChannel")}
              accessibilityRole="button"
              accessibilityState={{
                selected: sortMode === "channel-grouped",
              }}
              onPress={() => setSortMode("channel-grouped")}
              style={[
                themedStyles.sortChip,
                sortMode === "channel-grouped"
                  ? themedStyles.sortChipActive
                  : themedStyles.sortChipInactive,
              ]}
            >
              <Text
                className={`text-xs ${sortMode === "channel-grouped" ? "text-action-primary-bg" : "text-text-muted"}`}
              >
                {t("podcast:favorites.groupByChannel")}
              </Text>
            </TouchableOpacity>
          </View>

          {!podcastQueryOptions.enabled || favoritesLoading ? (
            <View
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel={t("podcast:favorites.loading")}
              className="items-center py-10"
            >
              <ActivityIndicator color={colors.text.primary} />
            </View>
          ) : favoritesError ||
            (favoritesPaused && favoriteItems.length === 0) ? (
            <SurfaceCard className="items-center px-5 py-10">
              <Text
                accessibilityRole="header"
                className="text-text-primary text-xl font-bold"
              >
                {t("podcast:favorites.unavailableTitle")}
              </Text>
              <Text className="mt-2 text-center text-text-secondary text-sm">
                {t("podcast:favorites.unavailableMessage")}
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                onPress={() => {
                  refreshMobileQueryConnectivity();
                  void refetchFavorites();
                }}
              >
                <View className="flex-row items-center">
                  <RefreshCw size={14} color={colors.text.inverse} />
                  <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">
                    {t("podcast:actions.tryAgain")}
                  </Text>
                </View>
              </TouchableOpacity>
            </SurfaceCard>
          ) : sortMode === "favorite-time" ? (
            <FlatList
              data={sortedByFavoriteTime}
              showsVerticalScrollIndicator={false}
              initialNumToRender={2}
              maxToRenderPerBatch={2}
              windowSize={5}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={themedStyles.libraryListContent}
              ListEmptyComponent={
                <View className="mt-10 items-center">
                  <Text className="text-text-muted text-sm">
                    {t("podcast:favorites.empty")}
                  </Text>
                </View>
              }
              renderItem={({ item }) => renderFavoriteEpisodeRow(item, true)}
            />
          ) : (
            <SectionList
              sections={visibleGroupedByFeed}
              showsVerticalScrollIndicator={false}
              initialNumToRender={2}
              maxToRenderPerBatch={2}
              windowSize={5}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={themedStyles.libraryListContent}
              renderSectionHeader={({ section }) => (
                <TouchableOpacity
                  className="mb-1 mt-2 flex-row items-center justify-between px-1 py-1"
                  activeOpacity={0.75}
                  onPress={() => toggleFavoriteFeedCollapsed(section.feedId)}
                  accessibilityRole="button"
                  accessibilityState={{
                    expanded: !collapsedFavoriteFeedIds.has(section.feedId),
                  }}
                >
                  <View className="me-2 flex-1 flex-row items-center">
                    {collapsedFavoriteFeedIds.has(section.feedId) ? (
                      <ForwardChevronIcon size={15} color={colors.text.muted} />
                    ) : (
                      <ChevronDown size={15} color={colors.text.muted} />
                    )}
                    <Text
                      className="ms-1 flex-1 text-text-primary text-sm font-semibold"
                      numberOfLines={1}
                    >
                      {section.title}
                    </Text>
                  </View>
                  <Text className="text-text-muted text-xs">
                    {t("podcast:counts.favorite", {
                      count: section.itemCount,
                      formattedCount: formatter.formatNumber(section.itemCount),
                    })}
                  </Text>
                </TouchableOpacity>
              )}
              renderItem={({ item }) => renderFavoriteEpisodeRow(item, false)}
            />
          )}
        </View>
      ),
      [
        collapsedFavoriteFeedIds,
        colors,
        favoriteItems,
        favoritesError,
        favoritesLoading,
        favoritesPaused,
        formatter,
        podcastQueryOptions,
        refetchFavorites,
        renderFavoriteEpisodeRow,
        sortMode,
        sortedByFavoriteTime,
        t,
        themedStyles,
        toggleFavoriteFeedCollapsed,
        visibleGroupedByFeed,
      ],
    ),
    playlists: useMemo(
      () => (
        <View className="flex-1 px-4 pt-4">
          <Pressable
            className="mb-3 flex-row items-center justify-between"
            onPress={Keyboard.dismiss}
          >
            <Text className="text-text-muted text-xs">
              {t("podcast:counts.playlist", {
                count: playlists.length,
                formattedCount: formatter.formatNumber(playlists.length),
              })}
            </Text>
            <PodcastNewPlaylistButton onPress={() => setCreateOpen(true)} />
          </Pressable>

          {playlistsLoading ? (
            <ActivityIndicator
              accessibilityRole="progressbar"
              accessibilityLabel={t("podcast:playlists.loading")}
              color={colors.text.primary}
            />
          ) : playlistsLoadFailed ? (
            <View className="items-center py-14">
              <Text accessibilityRole="alert" className="text-text-secondary">
                {t("podcast:playlists.unavailableMessage")}
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => {
                  refreshMobileQueryConnectivity();
                  void loadPlaylists(true);
                }}
                className="px-4 py-3"
              >
                <Text className="text-text-primary">
                  {t("podcast:actions.tryAgain")}
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <PodcastPlaylistList
              playlists={playlists}
              coverImageUrls={playlistCoverImageUrls}
              coverCacheOnly={activeTab !== "playlists"}
              contentContainerStyle={themedStyles.libraryListContent}
              onDeletePlaylist={handleDeletePlaylist}
            />
          )}
        </View>
      ),
      [
        activeTab,
        formatter,
        handleDeletePlaylist,
        playlistCoverImageUrls,
        playlists,
        playlistsLoading,
        playlistsLoadFailed,
        loadPlaylists,
        colors,
        t,
        themedStyles,
      ],
    ),
  };

  return (
    <MobileTabScreen testID="podcast-screen">
      <PodcastDownloadArtworkRepair
        downloadScopeKey={downloadScopeKey}
        setDownloadCoverImageByEpisodeId={setDownloadCoverImageByEpisodeId}
      />
      <PodcastTabPager
        key={downloadScopeKey ?? "pending"}
        tabs={tabs}
        activeTab={activeTab}
        navigationRequest={tabNavigationRequest}
        onTabChange={setActiveTab}
        renderPage={(tab) => pages[tab]}
      />

      <Modal
        visible={importing}
        transparent
        animationType="fade"
        onRequestClose={() => undefined}
      >
        <View
          accessibilityViewIsModal
          className="flex-1 items-center justify-center px-6"
          style={themedStyles.modalScrimMuted}
        >
          <View
            className="w-full rounded-2xl border border-border-default bg-surface-card p-5"
            style={themedStyles.neutralBorder}
          >
            <View className="flex-row items-center">
              <ActivityIndicator
                accessibilityLabel={t("podcast:import.importingA11y")}
                size="small"
                color={colors.text.primary}
              />
              <Text
                accessibilityLiveRegion="polite"
                className="ml-3 text-text-primary font-semibold"
              >
                {importStatusText || t("podcast:import.importing")}
              </Text>
            </View>
          </View>
        </View>
      </Modal>

      <NativeBottomSheet
        visible={Boolean(importReport)}
        onDismiss={() => setImportReport(null)}
        snapPoints={["65%", "100%"]}
        backdropTestID="opml-import-report-backdrop"
        testID="opml-import-report-sheet"
      >
        {importReport ? (
          <PodcastImportReportSurface
            report={importReport}
            onClose={() => setImportReport(null)}
          />
        ) : null}
      </NativeBottomSheet>

      <PodcastPlaylistEditorSheet
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreatePlaylist}
      />

      <PodcastPlaylistModal
        visible={playlistModalOpen}
        episodeId={playlistTargetEpisodeId ?? undefined}
        playlists={playlists}
        coverImageUrls={playlistCoverImageUrls}
        isSaving={playlistSaving}
        feedbackMessage={playlistFeedback}
        feedbackTone="error"
        onClose={() => {
          setPlaylistFeedback(null);
          setPlaylistModalOpen(false);
        }}
        onCreatePlaylist={handleCreatePlaylistFromModal}
        onSelectPlaylist={handleSelectPlaylist}
      />
    </MobileTabScreen>
  );
}

export default PodcastHomeScreen;
