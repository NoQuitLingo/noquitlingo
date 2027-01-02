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
  Pressable,
  SectionList,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import {
  useBoundedViewport,
  useTabPlayerClearance,
} from "../../../lib/mobileWindowInsets";
import { BookCoverAnimationProvider } from "../../../components/library/BookCoverAnimation";
import { useCoverGridRows } from "../../../components/library/useCoverGridLayout";
import { mobileLibraryToolbarRowStyle } from "../../../components/library/MobileLibraryToolbar";
import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { onlineManager, useQuery } from "@tanstack/react-query";
import {
  canShowPodcastTranscriptAction,
  classifyPodcastSearchInput,
  usePodcastSearch,
} from "@noquitlingo/shared";
import { readAcknowledgedPodcastPositions } from "@noquitlingo/shared/local-data";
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
import {
  ApiError,
  authService,
  podcastApi,
  type PodcastEpisode,
  type PodcastFavoriteItem,
  type PodcastFeed,
} from "@noquitlingo/api";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  selectCurrentEpisode,
  useDownloadStore,
  usePodcastStore,
} from "@noquitlingo/store";
import { downloadService } from "../../../services/DownloadService";
import { usePodcastMutations } from "@noquitlingo/shared";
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
import * as Sharing from "expo-sharing";
import { mobileRoutes } from "../../../navigation/routes";
import { resolveAssetUrl } from "../../../utils/navHelpers";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { refreshMobileQueryConnectivity } from "../../../lib/queryLifecycle";
import { useManualRefresh } from "../../../hooks/useManualRefresh";
import {
  getScopedPodcastDownload,
  selectScopedPodcastActiveDownloads,
  selectScopedPodcastDownloads,
} from "../downloadScope";
import { usePodcastDownloadDeletion } from "../usePodcastDownloadDeletion";
import { withFeedImageFallback } from "../episodeMetadata";
import {
  PodcastHomeContinueRail,
  PodcastHomeEmptyState,
  type PodcastHomeContinueItem,
} from "../PodcastHomeSurfaces";
import { PodcastTabPager } from "../PodcastTabPager";
import { PodcastDiscoveryCategories } from "../PodcastDiscoveryCategories";
import {
  PodcastHomeDownloadedPlaybackRow,
  PodcastHomeFavoritePlaybackRow,
} from "../PodcastHomePlaybackRows";
import { PodcastDownloadTaskRow } from "../PodcastDownloadTaskRow";
import {
  PodcastContentState,
  PodcastLoadFailure,
} from "../PodcastContentState";
import { PodcastNewPlaylistButton } from "../PodcastNewPlaylistButton";
import { PodcastPlaylistList } from "../PodcastPlaylistList";
import { usePodcastPlaylistCovers } from "../usePodcastPlaylistCovers";
import {
  reconcilePodcastPlaylists,
  upsertPodcastPlaylist,
} from "../podcastPlaylistState";
import { PodcastPlaylistModal } from "../PodcastPlaylistModal";
import { PodcastPlaylistEditorSheet } from "../PodcastPlaylistEditorSheet";
import {
  PodcastSubscriptionImportButton,
  PodcastSubscriptionImportFeedback,
} from "../PodcastSubscriptionImportControls";
import { getPodcastSubscriptionErrorMessage } from "../podcastSubscriptionFeedback";
import { usePodcastSubscriptionFileImport } from "../usePodcastSubscriptionFileImport";
import { usePodcastSubscribeRequests } from "../usePodcastSubscribeRequests";
import {
  isPodcastTranscriptTracked,
  usePodcastIntensiveListeningAction,
} from "../usePodcastIntensiveListeningAction";
import { getPodcastTranscriptAction } from "../transcriptionAction";
import {
  CloudOff,
  Download,
  Heart,
  Library,
  ListMusic,
  ChevronDown,
  RefreshCw,
  Search,
  type LucideIcon,
} from "lucide-react-native";
import { IconButton, SearchInput } from "../../../components/ui";
import {
  confirmNativeDialog,
  showNativeAlert,
} from "../../../components/ui/nativeDialog";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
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
  PodcastDiscoveryCard,
  type PodcastCardItem,
} from "../PodcastCards";
import { PodcastSubscriptionGrid } from "../PodcastSubscriptionGrid";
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
  PODCAST_DISCOVERY_LIMIT,
  readStringParam,
  sortFavoritesByFavoriteTime,
  type PodcastTopTab,
} from "../podcastHomeHelpers";
import { rgbaToken, spacingTokens } from "../../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

const styles = createThemedStyles(({ colors }) => ({
  libraryPane: {
    flex: 1,
    paddingHorizontal: spacingTokens.lg,
    paddingTop: spacingTokens.lg,
  },
  discoveryRow: { flexDirection: "row", gap: 8 },
  discoveryCell: { flex: 1, minWidth: 0 },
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
  discoveryCategories: { marginBottom: 24 },
  compactSearchGap: { marginBottom: 10 },
  dockedContent: { paddingBottom: 16 },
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
}));

const topTabIcons: Record<PodcastTopTab, LucideIcon> = {
  library: Library,
  search: Search,
  downloads: CloudOff,
  favorites: Heart,
  playlists: ListMusic,
};

const formatTopTabLabel = (
  tab: PodcastTopTab,
  t: ReturnType<typeof useI18n>["t"],
) => {
  if (tab === "search") return t("podcast:tabs.search");
  if (tab === "downloads") return t("podcast:tabs.downloads");
  if (tab === "favorites") return t("podcast:tabs.favorites");
  if (tab === "playlists") return t("podcast:tabs.playlists");
  return t("podcast:tabs.listen");
};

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
  return (
    <BookCoverAnimationProvider>
      <PodcastHomeContent />
    </BookCoverAnimationProvider>
  );
}

function PodcastHomeContent() {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const dockHeight = useTabPlayerClearance();
  const compactSearch = useWindowDimensions().height < 500 && dockHeight > 0;
  const bounded = useBoundedViewport();
  const gridContentStyle = useMemo(
    () =>
      bounded
        ? themedStyles.dockedContent
        : dockHeight
          ? { paddingBottom: Math.max(142, dockHeight + 16) }
          : themedStyles.libraryListContent,
    [bounded, dockHeight, themedStyles],
  );
  const { formatter, t } = useI18n();
  const router = useRouter();
  const params = useLocalSearchParams<{
    tab?: string | string[];
  }>();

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
  const reloadSubscriptions = useCallback(() => {
    refreshMobileQueryConnectivity();
    return refetch();
  }, [refetch]);
  const notifySubscriptionRefreshFailure = useCallback(() => {
    if (subscriptionsLoaded) {
      showRefreshNotice(
        describeMessage("podcast:library.mobile.refreshFailed"),
      );
    }
  }, [subscriptionsLoaded]);
  const { refreshing: subscriptionsRetrying, refresh: retrySubscriptions } =
    useManualRefresh(
      reloadSubscriptions,
      downloadScopeKey,
      notifySubscriptionRefreshFailure,
    );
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
    hasLoaded: searchLoaded,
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
  const reloadFavorites = useCallback(() => {
    refreshMobileQueryConnectivity();
    return refetchFavorites();
  }, [refetchFavorites]);
  const { refreshing: favoritesRetrying, refresh: retryFavorites } =
    useManualRefresh(reloadFavorites, downloadScopeKey);
  const favoritesUnavailable =
    favoritesError ||
    (favoriteItems.length === 0 && (favoritesPaused || favoritesRetrying));
  const { unsubscribe, addFavorite, removeFavorite } =
    usePodcastMutations(podcastQueryOptions);
  const {
    requests: subscriptionRequests,
    submit: submitSubscription,
    forget: forgetSubscriptionReceipt,
  } = usePodcastSubscribeRequests(podcastQueryOptions);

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
  const discoveryItems = isResolvingRssFeed
    ? []
    : isDiscoverySearchMode
      ? searchResults
      : trending;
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
  const {
    columnCount,
    rowWidth: discoveryRowWidth,
    rows: visibleDiscoveryRows,
    listProps: discoveryListProps,
    onHeadingLayout,
    onFirstRowLayout,
  } = useCoverGridRows(discoveryItems, {
    itemKey: "rss_url",
    gap: 8,
    paddingHorizontal: 0,
  });
  const discoveryError = isDiscoverySearchMode
    ? !searchLoaded && (searchError || searchPaused)
    : trendingError || (trendingPaused && trending.length === 0);
  const discoveryRateLimited = isDiscoverySearchMode
    ? searchErrorCode === "discovery_rate_limited" ||
      (searchFailure instanceof ApiError && searchFailure.status === 429)
    : trendingErrorCode === "discovery_rate_limited";
  const discoveryErrorMessage = discoveryError
    ? t(
        discoveryRateLimited
          ? "podcast:discovery.mobile.rateLimited"
          : isDiscoverySearchMode
            ? "podcast:discovery.mobile.searchFailed"
            : "podcast:discovery.mobile.trendingFailed",
      )
    : null;
  const discoveryScope = podcastDiscoveryQueryOptions.enabled
    ? JSON.stringify([
        downloadScopeKey,
        searchQuery,
        selectedPodcastCategorySlug,
      ])
    : null;
  const reloadDiscovery = useCallback(async () => {
    refreshMobileQueryConnectivity();
    if (!isDiscoverySearchMode)
      return refetchTrending({ cancelRefetch: false });
    if (onlineManager.isOnline())
      return refetchSearch({ cancelRefetch: false });
  }, [isDiscoverySearchMode, refetchSearch, refetchTrending]);
  const { refreshing: discoveryRetrying, refresh: refreshDiscovery } =
    useManualRefresh(reloadDiscovery, discoveryScope);
  const [discoveryRetryMessage, setDiscoveryRetryMessage] = useState<{
    scope: string | null;
    message: string;
  } | null>(null);
  const retryDiscovery = useCallback(() => {
    if (!discoveryErrorMessage) return;
    setDiscoveryRetryMessage({
      scope: discoveryScope,
      message: discoveryErrorMessage,
    });
    void refreshDiscovery();
  }, [discoveryErrorMessage, discoveryScope, refreshDiscovery]);
  const visibleDiscoveryError = isResolvingRssFeed
    ? null
    : discoveryRetrying && discoveryRetryMessage?.scope === discoveryScope
      ? discoveryRetryMessage?.message
      : discoveryErrorMessage;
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
    retry: retryPlaylists,
    retrying: playlistsRetrying,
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
  const {
    start: handleImportOpml,
    pending: importPending,
    importing,
    result: importResult,
    closeResult: closeImportResult,
  } = usePodcastSubscriptionFileImport({
    enabled: podcastQueryOptions.enabled,
    refreshLibrary: refetch,
    refreshPlaylists: loadPlaylists,
  });
  const [exporting, setExporting] = useState(false);
  // The retained Library pane must carry its rail through the native page slide,
  // including while Search is selected. Disabling the read withdraws its data.
  const {
    data: recentlyPlayedData,
    isLoading: recentlyPlayedLoading,
    revalidate: revalidateRecentlyPlayed,
    refetch: refetchRecentlyPlayed,
  } = useMobilePodcastRecentlyPlayed(downloadScopeKey);
  const recentlyPlayed = useMemo(() => {
    const items = filterRecentlyPlayedItems(recentlyPlayedData ?? []);
    if (!subscriptionsLoaded) return items;
    // Membership can change before the recent-history snapshot is reconciled.
    const subscribedIds = new Set(subscriptions.map((feed) => feed.id));
    return items.filter(({ feed }) => subscribedIds.has(feed.id));
  }, [recentlyPlayedData, subscriptions, subscriptionsLoaded]);
  const continueItems = useMemo<PodcastHomeContinueItem[]>(
    () =>
      recentlyPlayed.map(({ episode, feed }) => {
        const remaining = Math.max(
          0,
          (episode.duration_seconds || 0) - (episode.position_seconds || 0),
        );
        return {
          id: episode.id,
          title: episode.title,
          feedTitle: feed.title,
          artworkUris: resolvePodcastEpisodeArtworkImageUrls(
            episode,
            feed,
            resolveAssetUrl,
          ),
          progressPercent: getRecentlyPlayedProgressPercent(episode),
          remainingLabel:
            remaining > 0
              ? t("podcast:status.remaining", {
                  time: formatClockTime(remaining),
                })
              : t("podcast:status.completed"),
        };
      }),
    [recentlyPlayed, t],
  );
  const subscriptionsUnavailable =
    !subscriptionsLoaded && (subscriptionsError || subscriptionsRetrying);
  const libraryLoading = !subscriptionsLoaded && !subscriptionsUnavailable;
  // The two reads share one cold-entry placeholder. Once the rail is visible,
  // only an unfinished subscription read needs a separate list loading surface.
  const showLibraryLoadingPlaceholder =
    !subscriptionsUnavailable &&
    recentlyPlayed.length === 0 &&
    (recentlyPlayedLoading || libraryLoading);
  const [downloadCoverImageByEpisodeId, setDownloadCoverImageByEpisodeId] =
    useState<Record<number, string>>({});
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
  }, [downloadScopeKey]);

  const isPodcastHomeActive = useCallback(() => isMountedRef.current, []);

  const downloads = useMemo(
    () => selectScopedPodcastDownloads(downloadMap, downloadScopeKey),
    [downloadMap, downloadScopeKey],
  );
  const isFocused = useIsFocused();
  const watchEpisodes = useMemo(() => {
    if (!isFocused) return;
    if (activeTab === "downloads") return downloads.map((item) => item.episode);
    if (activeTab === "favorites")
      return favoriteItems.map((item) => item.episode);
  }, [activeTab, downloads, favoriteItems, isFocused]);
  const {
    openIntensiveListening,
    canTranscribe,
    transcriptStatuses: transcriptStatus = {},
  } = usePodcastIntensiveListeningAction({
    podcastScopeKey: downloadScopeKey,
    isStillActive: isPodcastHomeActive,
    watchEpisodes,
  });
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
    for (const [url, receipt] of subscriptionRequests) {
      if (receipt) feedsByRssUrl.set(url, receipt);
    }
    for (const feed of subscriptions) {
      const rssUrl = feed.rss_url?.trim();
      if (rssUrl) {
        feedsByRssUrl.set(rssUrl, feed);
      }
    }
    return feedsByRssUrl;
  }, [subscriptionRequests, subscriptions]);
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
      if (playlistsActive) void loadPlaylists();
    }, [loadPlaylists, playlistsActive]),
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
    const downloadsAtRequest = useDownloadStore.getState().downloads;
    try {
      const unconfirmed = selectScopedPodcastDownloads(
        downloadsAtRequest,
        downloadScopeKey,
      ).filter((item) => item.positionConfirmed === false);
      const acknowledged = await readAcknowledgedPodcastPositions(
        unconfirmed.map((item) => item.episode.id),
        getMobileClientCache().getScope(),
      ).catch(() => new Map<number, number>());
      if (
        !isCurrent() ||
        !isMountedRef.current ||
        latestDownloadScopeKeyRef.current !== downloadScopeKey
      )
        return;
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
        const initial = getScopedPodcastDownload(
          downloadsAtRequest,
          item.episode.id,
          downloadScopeKey,
        );
        if (item.episode.is_finished && !current.episode.is_finished) {
          update.is_finished = true;
        }
        // Batch responses have no observation time. Only move a confirmed
        // cursor, and never overwrite playback that changed during this read.
        const remotePosition = item.episode.position_seconds;
        const localPosition = current.episode.position_seconds;
        const canRefreshPosition =
          current.positionConfirmed ||
          localPosition == null ||
          localPosition === remotePosition ||
          acknowledged.get(item.episode.id) === localPosition;
        if (
          initial === current &&
          canRefreshPosition &&
          typeof remotePosition === "number" &&
          Number.isFinite(remotePosition) &&
          remotePosition >= 0 &&
          (!current.episode.is_finished || item.episode.is_finished) &&
          (!current.positionConfirmed ||
            localPosition !== remotePosition ||
            current.episode.progress_percent !== item.episode.progress_percent)
        ) {
          update.position_seconds = remotePosition;
          update.progress_percent = item.episode.progress_percent;
        }
        if (
          nextMetadata.image_url &&
          nextMetadata.image_url !== current.episode.image_url?.trim()
        ) {
          update.image_url = nextMetadata.image_url;
        }
        const initialStatus = initial?.episode.transcript_status;
        const currentStatus = current.episode.transcript_status;
        const nextStatus = item.episode.transcript_status;
        // An episode batch can begin before a job is accepted or finish after
        // a poll. While a job is tracked, only its status may replace busy.
        if (
          typeof nextStatus === "string" &&
          nextStatus !== currentStatus &&
          initialStatus === currentStatus &&
          !(
            getPodcastTranscriptAction(currentStatus).kind === "wait" &&
            (nextStatus === "none" ||
              isPodcastTranscriptTracked(downloadScopeKey, item.episode.id))
          )
        ) {
          update.transcript_status = nextStatus;
        }
        if (Object.keys(update).length > 0) {
          store.updateDownloadEpisode(
            item.episode.id,
            update,
            downloadScopeKey,
            "server",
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
    if (subscriptionsRetrying) return;
    void retrySubscriptions();
    void refetchRecentlyPlayed();
    void loadSubscriptionAccessCounts();
  }, [
    loadSubscriptionAccessCounts,
    refetchRecentlyPlayed,
    retrySubscriptions,
    subscriptionsRetrying,
  ]);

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
      const current = authService.captureRuntimeGuard();
      try {
        if (await submitSubscription(rssUrl, item.title))
          playMobileHaptic("selection", current);
      } catch (error) {
        if (!current()) return;
        reportMobileActionFailure(error, {
          operation: "podcast.subscription.subscribe",
        });
        showNativeNotice({
          title: describeMessage("podcast:subscription.notAddedTitle"),
          message: getPodcastSubscriptionErrorMessage(error, "subscribe", t),
          tone: "warning",
        });
      }
    },
    [submitSubscription, t],
  );

  const renderDiscoveryRow = useCallback(
    ({ item: row, index }: { item: PodcastCardItem[]; index: number }) => (
      <View
        style={[themedStyles.discoveryRow, { width: discoveryRowWidth }]}
        onLayout={index === 0 ? onFirstRowLayout : undefined}
      >
        {row.map((item) => (
          <View key={item.rss_url} style={themedStyles.discoveryCell}>
            <PodcastDiscoveryCard
              item={item}
              onPress={openFeed}
              onSubscribePress={handleDiscoverySubscribe}
              isSubscribed={isDiscoveryItemSubscribed(item)}
              isSubscriptionPending={
                subscriptionRequests.get(item.rss_url?.trim() || "") === null
              }
              isSubscriptionDisabled={!podcastQueryOptions.enabled}
            />
          </View>
        ))}
        {Array.from({ length: columnCount - row.length }, (_, index) => (
          <View key={index} style={themedStyles.discoveryCell} />
        ))}
      </View>
    ),
    [
      columnCount,
      discoveryRowWidth,
      onFirstRowLayout,
      themedStyles,
      handleDiscoverySubscribe,
      isDiscoveryItemSubscribed,
      openFeed,
      podcastQueryOptions.enabled,
      subscriptionRequests,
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
        coverUri: resolvePodcastArtworkImageUrl(feed, resolveAssetUrl),
      });
      if (!confirmed) return;

      const current = authService.captureRuntimeGuard();
      try {
        await unsubscribe(feed.id, feed.title);
        if (current()) forgetSubscriptionReceipt(feed.id);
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
    [forgetSubscriptionReceipt, t, unsubscribe],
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

  const handleContinuePress = useCallback(
    (item: PodcastHomeContinueItem) => handlePlay(Number(item.id)),
    [handlePlay],
  );

  const { requestDeletion, deletingDownloads } = usePodcastDownloadDeletion(
    isFocused ? downloadScopeKey : null,
    activeTab,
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
    if (playlistSaving || playlistTargetEpisodeId == null) return false;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    try {
      setPlaylistSaving(true);
      const playlist = await createPlaylistWithEpisode(
        name,
        playlistTargetEpisodeId,
      );
      if (!isCurrentRuntime()) return false;
      applyPlaylistUpdate(playlist);
      setPlaylistFeedback(null);
      return true;
    } catch (error) {
      if (!isCurrentRuntime()) return false;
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
      return false;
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
      const status =
        transcriptStatus[episodeId] ?? item.episode.transcript_status;
      const episodeWithFeedArtwork = withFeedImageFallback(
        item.episode,
        resolvePodcastArtworkImageUrl(item.feed, resolveAssetUrl),
      );
      const artworkUris = resolvePodcastEpisodeArtworkImageUrls(
        item.episode,
        item.feed,
        resolveAssetUrl,
      );

      return (
        <PodcastHomeFavoritePlaybackRow
          episodeId={episodeId}
          artworkUris={artworkUris}
          deletingDownload={deletingDownloads[episodeId]}
          favoriteBusy={Boolean(removingFavorite[episodeId])}
          feedTitle={showFeedTitle ? item.feed.title : undefined}
          isFinished={item.episode.is_finished}
          isOffline={isOffline}
          downloadStatus={
            activeDownload?.status ??
            (preparingDownload ? "pending" : undefined)
          }
          downloadProgress={activeDownload?.progress}
          transcriptStatus={status}
          transcriptTracked={Boolean(transcriptStatus[episodeId])}
          onAddToPlaylist={() => void handleAddToPlaylist(episodeId)}
          onOpenIntensive={
            canShowPodcastTranscriptAction(status, canTranscribe)
              ? () => handleOpenIntensive(episodeWithFeedArtwork)
              : undefined
          }
          onPress={(preview) => handlePlay(episodeId, "favorites", preview)}
          onRemoveFavorite={() => void handleToggleFavorite(episodeId, false)}
          onToggleDownload={() => {
            if (isOffline) {
              void requestDeletion(item.episode, artworkUris);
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
      deletingDownloads,
      requestDeletion,
      canTranscribe,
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
      (Object.keys(topTabIcons) as PodcastTopTab[]).map((key) => ({
        key,
        Icon: topTabIcons[key],
        label: formatTopTabLabel(key, t),
      })),
    [t],
  );
  // Cache each pane by its own data/actions, not the pager's selected tab.
  // Selection must never reconstruct every retained offscreen list.
  const pages = {
    library: useMemo(
      () => (
        <View style={themedStyles.libraryPane}>
          <PodcastSubscriptionGrid
            feeds={sortedSubscriptions}
            onOpen={openFeed}
            onUnsubscribe={handleLibraryFeedUnsubscribe}
            contentContainerStyle={gridContentStyle}
            ListHeaderComponent={
              <>
                <View style={mobileLibraryToolbarRowStyle}>
                  {subscriptionsLoaded ? (
                    <Text
                      className="shrink text-text-muted text-xs"
                      maxFontSizeMultiplier={1.7}
                    >
                      {t("podcast:counts.subscription", {
                        count: subscriptions.length,
                        formattedCount: formatter.formatNumber(
                          subscriptions.length,
                        ),
                      })}
                    </Text>
                  ) : null}
                  <View className="ms-auto flex-row items-center">
                    {subscriptionsLoaded ? (
                      <IconButton
                        accessibilityLabel={t("podcast:actions.refreshLibrary")}
                        onPress={handleRefreshLibrary}
                        busy={subscriptionsRetrying}
                        disabled={subscriptionsRetrying}
                        className="mr-2"
                        style={themedStyles.libraryToolbarButton}
                        icon={
                          subscriptionsRetrying ? (
                            <ActivityIndicator
                              size="small"
                              color={colors.text.muted}
                            />
                          ) : (
                            <RefreshCw size={14} color={colors.text.muted} />
                          )
                        }
                      />
                    ) : null}
                    <PodcastSubscriptionImportButton
                      onPress={handleImportOpml}
                      disabled={!podcastQueryOptions.enabled}
                      busy={importPending}
                      className="mr-2"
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
                <PodcastHomeContinueRail
                  items={continueItems}
                  onPressItem={handleContinuePress}
                />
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
              ) : subscriptionsUnavailable ? (
                <PodcastLoadFailure
                  Icon={topTabIcons.library}
                  message={t("podcast:library.mobile.loadFailed")}
                  onRetry={retrySubscriptions}
                  retryAccessibilityLabel={t("podcast:library.mobile.reload")}
                  retrying={subscriptionsRetrying}
                />
              ) : (
                <PodcastHomeEmptyState
                  kind="library"
                  onAction={() => switchTab("search")}
                />
              )
            }
          />
        </View>
      ),
      [
        colors,
        exporting,
        formatter,
        gridContentStyle,
        handleExportOpml,
        handleImportOpml,
        handleLibraryFeedUnsubscribe,
        handleContinuePress,
        handleRefreshLibrary,
        importPending,
        libraryLoading,
        openFeed,
        continueItems,
        podcastQueryOptions.enabled,
        retrySubscriptions,
        showLibraryLoadingPlaceholder,
        sortedSubscriptions,
        subscriptions,
        subscriptionsLoaded,
        subscriptionsRetrying,
        subscriptionsUnavailable,
        switchTab,
        t,
        themedStyles,
      ],
    ),
    search: useMemo(
      () => (
        <View
          className="flex-1 px-4"
          style={{ paddingTop: compactSearch ? 8 : 16 }}
        >
          <View
            className="flex-row items-center"
            style={
              compactSearch
                ? themedStyles.compactSearchGap
                : themedStyles.discoveryCategories
            }
          >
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
                searchSubmitBusy && !discoveryRetrying ? (
                  <ActivityIndicator size="small" color={colors.text.inverse} />
                ) : (
                  <Search size={18} color={colors.text.inverse} />
                )
              }
            />
          </View>

          <PodcastDiscoveryCategories
            categories={podcastCategories}
            selectedSlug={selectedPodcastCategorySlug}
            onSelect={setSelectedPodcastCategorySlug}
            style={
              compactSearch
                ? themedStyles.compactSearchGap
                : themedStyles.discoveryCategories
            }
          />

          <FlatList
            testID="podcast-discovery-list"
            // Virtualization counts rows. Retaining six rows on a wide
            // display rebuilds two dozen cards on every regroup.
            initialNumToRender={columnCount > 2 ? 3 : 6}
            maxToRenderPerBatch={columnCount > 2 ? 2 : 4}
            windowSize={columnCount > 2 ? 3 : 5}
            key={
              isResolvingRssFeed
                ? "rss-resolving"
                : isDiscoverySearchMode
                  ? "search-results"
                  : "search-trending"
            }
            {...discoveryListProps}
            data={visibleDiscoveryRows}
            keyExtractor={(row) => `rss-${row[0].rss_url}`}
            renderItem={renderDiscoveryRow}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={gridContentStyle}
            ListHeaderComponent={
              visibleDiscoveryRows.length > 0 && !discoveryBusy ? (
                <View
                  onLayout={onHeadingLayout}
                  className="pb-5 flex-row items-center"
                >
                  <View className="mr-3 h-8 w-1.5 rounded-full bg-action-primary-bg" />
                  <Text
                    className="shrink text-text-primary text-xl font-bold font-serif"
                    maxFontSizeMultiplier={1.7}
                  >
                    {discoveryTitle}
                  </Text>
                </View>
              ) : null
            }
            ListEmptyComponent={
              visibleDiscoveryError ? (
                <PodcastLoadFailure
                  Icon={topTabIcons.search}
                  message={visibleDiscoveryError}
                  onRetry={retryDiscovery}
                  retryAccessibilityLabel={t(
                    isDiscoverySearchMode
                      ? "podcast:discovery.mobile.reloadSearch"
                      : "podcast:discovery.mobile.reloadTrending",
                  )}
                  retrying={discoveryRetrying}
                />
              ) : discoveryBusy ? (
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
        compactSearch,
        discoveryBusy,
        columnCount,
        discoveryListProps,
        gridContentStyle,
        onHeadingLayout,
        discoveryRetrying,
        discoveryTitle,
        handleSubmitSearch,
        isDiscoverySearchMode,
        isResolvingRssFeed,
        podcastCategories,
        renderDiscoveryRow,
        retryDiscovery,
        searchInput,
        searchQuery,
        searchSubmitBusy,
        selectedPodcastCategorySlug,
        t,
        themedStyles,
        visibleDiscoveryError,
        visibleDiscoveryRows,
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
            contentContainerStyle={gridContentStyle}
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
                  isFinished={Boolean(item.episode.is_finished)}
                  metadata={`${formatter.formatFileSize(item.size)} • ${formatter.formatDuration(
                    item.episode.duration_seconds || 0,
                    { maxUnits: 2, unitDisplay: "short" },
                  )}`}
                  artworkUris={coverImageUrls}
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
                  onOpenIntensive={
                    canShowPodcastTranscriptAction(
                      transcriptStatus[item.episode.id] ??
                        item.episode.transcript_status,
                      canTranscribe,
                    )
                      ? () => handleOpenIntensive(item.episode)
                      : undefined
                  }
                  deletingDownload={deletingDownloads[item.episode.id]}
                  onDelete={() =>
                    void requestDeletion(
                      item.episode,
                      coverImageUrls,
                      CARD_IMAGE_PLACEHOLDER,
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
        gridContentStyle,
        colors,
        downloadCoverImageByEpisodeId,
        downloadScopeKey,
        favoriteEpisodeIdSet,
        formatter,
        handleAddToPlaylist,
        handleCancelDownload,
        deletingDownloads,
        requestDeletion,
        canTranscribe,
        handleOpenIntensive,
        handlePlay,
        handleRetryDownload,
        handleToggleFavorite,
        removingFavorite,
        sortedDownloads,
        transcriptStatus,
        t,
        themedStyles,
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

          {favoritesUnavailable ? (
            <PodcastLoadFailure
              Icon={topTabIcons.favorites}
              message={t("podcast:favorites.mobile.loadFailed")}
              onRetry={retryFavorites}
              retryAccessibilityLabel={t("podcast:favorites.mobile.reload")}
              retrying={favoritesRetrying}
            />
          ) : !podcastQueryOptions.enabled || favoritesLoading ? (
            <View
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel={t("podcast:favorites.loading")}
              className="items-center py-10"
            >
              <ActivityIndicator color={colors.text.primary} />
            </View>
          ) : sortMode === "favorite-time" ? (
            <FlatList
              data={sortedByFavoriteTime}
              showsVerticalScrollIndicator={false}
              initialNumToRender={2}
              maxToRenderPerBatch={2}
              windowSize={5}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={gridContentStyle}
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
              contentContainerStyle={gridContentStyle}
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
        gridContentStyle,
        colors,
        favoritesLoading,
        favoritesRetrying,
        favoritesUnavailable,
        formatter,
        podcastQueryOptions,
        renderFavoriteEpisodeRow,
        retryFavorites,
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
            {!playlistsLoading && !playlistsLoadFailed && !playlistsRetrying ? (
              <Text className="text-text-muted text-xs">
                {t("podcast:counts.playlist", {
                  count: playlists.length,
                  formattedCount: formatter.formatNumber(playlists.length),
                })}
              </Text>
            ) : null}
            <View className="ms-auto">
              <PodcastNewPlaylistButton onPress={() => setCreateOpen(true)} />
            </View>
          </Pressable>

          {playlistsLoadFailed || playlistsRetrying ? (
            <PodcastLoadFailure
              Icon={topTabIcons.playlists}
              message={t("podcast:playlists.mobile.loadFailed")}
              onRetry={retryPlaylists}
              retryAccessibilityLabel={t("podcast:playlists.mobile.reload")}
              retrying={playlistsRetrying}
            />
          ) : playlistsLoading ? (
            <PodcastContentState
              kind="loading"
              message={t("podcast:playlists.loading")}
            />
          ) : (
            <PodcastPlaylistList
              playlists={playlists}
              coverImageUrls={playlistCoverImageUrls}
              coverCacheOnly={activeTab !== "playlists"}
              contentContainerStyle={gridContentStyle}
              onDeletePlaylist={handleDeletePlaylist}
            />
          )}
        </View>
      ),
      [
        activeTab,
        formatter,
        gridContentStyle,
        handleDeletePlaylist,
        playlistCoverImageUrls,
        playlists,
        playlistsLoading,
        playlistsLoadFailed,
        playlistsRetrying,
        retryPlaylists,
        t,
        themedStyles,
      ],
    ),
  };

  return (
    <MobileTabScreen testID="podcast-screen" avoidBottomTabs>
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

      <PodcastSubscriptionImportFeedback
        importing={importing}
        result={importResult}
        closeResult={closeImportResult}
      />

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
