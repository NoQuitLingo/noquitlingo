import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import {
  classifyPodcastSearchInput,
  formatPodcastImportSummary,
  getPodcastFeedHost,
  getPodcastImportIssueLabel,
  getPodcastImportIssueMessage,
  PODCAST_FEED_URL_INVALID_MESSAGE,
  usePodcastCategories,
  usePodcastSearch,
  useSubscriptions,
  useTrendingPodcasts,
} from "@lumoralingo/shared";
import { podcastActivity } from "@lumoralingo/shared/current-activity";
import {
  podcastApi,
  type PodcastEpisode,
  type PodcastFavoriteItem,
  type PodcastFeed,
} from "@lumoralingo/api";
import {
  selectCurrentEpisode,
  selectIsPlaying,
  useDownloadStore,
  usePodcastStore,
} from "@lumoralingo/store";
import { downloadService } from "../../../services/DownloadService";
import { usePodcastFavorites, usePodcastMutations } from "@lumoralingo/shared";
import { formatDuration } from "@lumoralingo/shared";
import {
  addEpisodeToPlaylist,
  createPlaylist,
  createPlaylistWithEpisode,
  deletePlaylist,
  getPlaylists,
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
import {
  getScopedPodcastDownload,
  selectScopedPodcastActiveDownloads,
  selectScopedPodcastDownloads,
} from "../downloadScope";
import { confirmPodcastDownloadDeletion } from "../downloadDeletion";
import { DOWNLOAD_COVER_OVERLAY_COLOR } from "../downloadsCoverOverlay";
import { withFeedImageFallback } from "../episodeMetadata";
import { PodcastArtworkImage } from "../PodcastArtworkImage";
import { PodcastHomeFavoriteEpisodeRow } from "../PodcastHomeSurfaces";
import { PodcastNewPlaylistButton } from "../PodcastNewPlaylistButton";
import { PodcastPlaylistList } from "../PodcastPlaylistList";
import { PodcastPlaylistModal } from "../PodcastPlaylistModal";
import { PodcastPlaylistEditorSheet } from "../PodcastPlaylistEditorSheet";
import { getPodcastSubscriptionErrorMessage } from "../podcastSubscriptionFeedback";
import {
  performPodcastSubscriptionImport,
  type PodcastSubscriptionImportReport,
} from "../podcastSubscriptionImportFlow";
import { usePodcastIntensiveListeningAction } from "../usePodcastIntensiveListeningAction";
import {
  CheckCircle,
  CloudOff,
  Download,
  Heart,
  Library,
  ListPlus,
  ListMusic,
  Clock,
  BookOpen,
  PlayCircle,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Rss,
  Search,
  Trash2,
  Upload,
  X,
  XCircle,
  Pause,
} from "lucide-react-native";
import {
  HeaderBackButton,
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
  formatDownloadSize,
  getRecentlyPlayedProgressPercent,
  groupFavoritesByFeed,
  getVisibleFavoriteFeedSections,
  isSamePodcastEpisodeIdentity,
  normalizeDownloadEpisodeMetadata,
  normalizeRecentlyPlayedItems,
  resolvePodcastArtworkImageUrl,
  resolvePodcastArtworkImageUrls,
  resolvePodcastEpisodeArtworkImageUrls,
  resolveDownloadedEpisodeCoverImageUrls,
  normalizeTopTab,
  readStringParam,
  sortFavoritesByFavoriteTime,
  type PodcastTopTab,
  type RecentlyPlayedItem,
} from "../podcastHomeHelpers";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../styles/surfaces";
import { statusToViewStyle } from "../../../styles/status";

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

const styles = StyleSheet.create({
  neutralBorder: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
  },
  elevatedBorder: {
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.default,
  },
  activeDownloadItem: {
    borderColor: colorTokens.action.primaryBg,
  },
  activeDownloadCover: {
    borderColor: colorTokens.text.inverse,
  },
  downloadCoverShell: {
    backgroundColor: colorTokens.surface.raised,
    borderColor: "transparent",
    borderWidth: 1,
  },
  libraryColumnWrapper: {
    justifyContent: "space-between",
  },
  libraryListContent: {
    paddingBottom: 24,
  },
  discoverySearchButton: {
    backgroundColor: colorTokens.action.primaryBg,
    borderColor: colorTokens.action.primaryBg,
    height: 56,
    width: 56,
  },
  discoverySearchField: {
    height: 56,
  },
  discoveryCategoryActive: {
    backgroundColor: colorTokens.action.primaryBg,
    borderColor: colorTokens.action.primaryBg,
  },
  discoveryCategoryInactive: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
  },
  discoveryCategoryContent: {
    gap: 8,
    paddingRight: 4,
  },
  discoveryEmptyState: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
    borderStyle: "dashed",
    borderWidth: 1,
  },
  bottomBorderDefault: {
    borderBottomColor: colorTokens.border.default,
  },
  topBorderDefault: {
    borderTopColor: colorTokens.border.default,
  },
  tabActiveBorder: {
    borderBottomColor: colorTokens.action.primaryBg,
  },
  tabInactiveBorder: {
    borderBottomColor: "transparent",
  },
  sortChip: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  sortChipActive: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
    borderColor: "transparent",
  },
  sortChipInactive: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
  },
  recentlyPlayedOverlay: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.16),
  },
  recentlyPlayedProgressTrack: {
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.82),
  },
  emptyIconSurface: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
  },
  mediaPlayOverlay: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.34),
  },
  activeDownloadOverlay: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.64),
  },
  downloadCoverOverlay: {
    backgroundColor: DOWNLOAD_COVER_OVERLAY_COLOR,
  },
  modalScrimMuted: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.4),
  },
});

const topTabMeta: Array<{
  key: PodcastTopTab;
  label: string;
  Icon: typeof Library;
}> = [
  { key: "library", label: "Library", Icon: Library },
  { key: "search", label: "Search", Icon: Search },
  { key: "downloads", label: "Downloads", Icon: CloudOff },
  { key: "favorites", label: "Favorites", Icon: Heart },
  { key: "playlists", label: "Playlists", Icon: ListMusic },
];

const PODCAST_DISCOVERY_LIMIT = 100;

export function PodcastHomeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    tab?: string | string[];
    from?: string | string[];
    collection?: string | string[];
  }>();
  const { width: viewportWidth } = useWindowDimensions();

  const isFromNavPodcastSource =
    readStringParam(params.from) === "nav" &&
    readStringParam(params.collection) === "podcast";

  const [activeTab, setActiveTab] = useState<PodcastTopTab>(
    normalizeTopTab(readStringParam(params.tab)),
  );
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
    setActiveTab(normalizeTopTab(readStringParam(params.tab)));
  }, [params.tab]);

  useEffect(() => {
    if (searchInput.trim().length === 0 && searchQuery.length > 0) {
      setSearchQuery("");
    }
  }, [searchInput, searchQuery]);

  const {
    feeds: subscriptions,
    isLoading: subsLoading,
    error: subscriptionsError,
    failure: subscriptionsFailure,
    refetch,
  } = useSubscriptions(podcastQueryOptions);
  const { categories: podcastCategories, failure: podcastCategoriesFailure } =
    usePodcastCategories(podcastDiscoveryQueryOptions);
  const {
    trending,
    isLoading: trendingLoading,
    error: trendingError,
    errorCode: trendingErrorCode,
    failure: trendingFailure,
    refetch: refetchTrending,
  } = useTrendingPodcasts(
    PODCAST_DISCOVERY_LIMIT,
    podcastDiscoveryQueryOptions,
  );
  const {
    results: searchResults,
    isLoading: searchLoading,
    error: searchError,
    errorCode: searchErrorCode,
    failure: searchFailure,
    refetch: refetchSearch,
  } = usePodcastSearch(searchQuery, podcastDiscoveryQueryOptions);
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);
  const currentPodcastEpisode = usePodcastStore(selectCurrentEpisode);
  const isCurrentPodcastPlaying = usePodcastStore(selectIsPlaying);
  const isCurrentPodcastBuffering = usePodcastStore(
    (state) => state.isBuffering,
  );
  const {
    items: favoriteItems,
    isLoading: favoritesLoading,
    error: favoritesError,
    failure: favoritesFailure,
    refetch: refetchFavorites,
  } = usePodcastFavorites(200, 0, podcastQueryOptions);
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
  const discoveryBusy = discoveryLoading || isResolvingRssFeed;
  const searchSubmitBusy =
    isResolvingRssFeed ||
    (discoveryLoading &&
      classifiedSearchInput.kind !== "feed-url" &&
      classifiedSearchInput.kind !== "invalid-feed-url");
  const visibleDiscoveryItems = isResolvingRssFeed ? [] : discoveryItems;
  const discoveryError = isDiscoverySearchMode ? searchError : trendingError;
  const discoveryErrorCode = isDiscoverySearchMode
    ? searchErrorCode
    : trendingErrorCode;
  const discoveryErrorMessage = discoveryError
    ? discoveryErrorCode === "discovery_rate_limited"
      ? "Podcast search is busy right now. Try again shortly."
      : discoveryError
    : null;
  const discoveryTitle = isDiscoverySearchMode
    ? selectedPodcastCategory
      ? `Search Results in ${selectedPodcastCategory.name}`
      : "Search Results"
    : selectedPodcastCategory
      ? `Trending in ${selectedPodcastCategory.name}`
      : "Trending Podcasts";

  const [sortMode, setSortMode] = useState<"favorite-time" | "channel-grouped">(
    "favorite-time",
  );
  const [collapsedFavoriteFeedIds, setCollapsedFavoriteFeedIds] = useState<
    Set<number>
  >(() => new Set());
  const [removingFavorite, setRemovingFavorite] = useState<
    Record<number, boolean>
  >({});
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [playlistTargetEpisodeId, setPlaylistTargetEpisodeId] = useState<
    number | null
  >(null);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [recentlyPlayed, setRecentlyPlayed] = useState<RecentlyPlayedItem[]>(
    [],
  );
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
  const [subscriptionAccessCounts, setSubscriptionAccessCounts] =
    useState<PodcastFeedAccessCounts>({});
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
    latestDownloadScopeKeyRef.current = downloadScopeKey;
    setDownloadCoverImageByEpisodeId({});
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

  const downloadedEpisodeIdSet = useMemo(
    () => new Set(downloads.map((item) => item.episode.id)),
    [downloads],
  );

  const groupedByFeed = useMemo(() => {
    return groupFavoritesByFeed(favoriteItems);
  }, [favoriteItems]);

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

  const loadPlaylists = useCallback(async () => {
    try {
      const data = await getPlaylists();
      setPlaylists(data);
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.playlists.load",
        severity: "warning",
      });
    }
  }, []);

  const loadSubscriptionAccessCounts = useCallback(async () => {
    setSubscriptionAccessCounts(await getPodcastFeedAccessCounts());
  }, []);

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
  const hasAuthoritativeSubscriptionState = !subsLoading && !subscriptionsError;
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

  useEffect(() => {
    void loadPlaylists();
  }, [loadPlaylists]);

  useFocusEffect(
    useCallback(() => {
      if (activeTab !== "playlists") {
        return;
      }
      void loadPlaylists();
    }, [activeTab, loadPlaylists]),
  );

  useEffect(() => {
    if (activeTab !== "library" || !downloadScopeKey) {
      return;
    }
    void loadSubscriptionAccessCounts();
  }, [activeTab, downloadScopeKey, loadSubscriptionAccessCounts]);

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

    try {
      const items = await podcastApi.getEpisodesBatch(episodeIds);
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
        const nextMetadata = normalizeDownloadEpisodeMetadata(
          item,
          resolveAssetUrl,
        );
        const currentImageUrl = current?.episode.image_url?.trim() || undefined;
        if (
          !current ||
          !nextMetadata.image_url ||
          nextMetadata.image_url === currentImageUrl
        ) {
          continue;
        }
        store.updateDownloadEpisode(
          item.episode.id,
          { image_url: nextMetadata.image_url },
          downloadScopeKey,
        );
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

    setDownloadCoverImageByEpisodeId((prev) =>
      prev[currentPodcastEpisode.id] === imageUrl
        ? prev
        : { ...prev, [currentPodcastEpisode.id]: imageUrl },
    );

    const currentImageUrl = currentDownload?.episode.image_url?.trim();
    if (currentDownload && currentImageUrl !== imageUrl) {
      store.updateDownloadEpisode(
        currentPodcastEpisode.id,
        { image_url: imageUrl },
        downloadScopeKey,
      );
    }
  }, [currentPodcastEpisode, downloadScopeKey]);

  useFocusEffect(
    useCallback(() => {
      if (activeTab !== "downloads") {
        return;
      }
      void refreshDownloadedEpisodeMetadata();
    }, [activeTab, refreshDownloadedEpisodeMetadata]),
  );

  const loadRecentlyPlayed = useCallback(async () => {
    try {
      const payload = (await podcastApi.getRecentlyPlayed()) as unknown;
      setRecentlyPlayed(
        filterRecentlyPlayedItems(
          normalizeRecentlyPlayedItems(payload, resolveAssetUrl),
        ),
      );
    } catch {
      // Keep the current rail visible when a background refresh fails.
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (activeTab !== "library" || !downloadScopeKey) {
        return;
      }
      void loadRecentlyPlayed();
    }, [activeTab, downloadScopeKey, loadRecentlyPlayed]),
  );

  const handleRefreshLibrary = useCallback(() => {
    void refetch();
    void loadRecentlyPlayed();
    void loadSubscriptionAccessCounts();
  }, [loadRecentlyPlayed, loadSubscriptionAccessCounts, refetch]);

  const cardWidth = Math.max(150, (viewportWidth - 32 - 8) / 2);

  const switchTab = (nextTab: PodcastTopTab) => {
    setActiveTab(nextTab);
    const nextParams: Record<string, string | undefined> = {};
    if (isFromNavPodcastSource) {
      nextParams.from = "nav";
      nextParams.collection = "podcast";
    }
    if (nextTab === "library") {
      nextParams.tab = undefined;
    } else {
      nextParams.tab = nextTab;
    }
    router.setParams(nextParams as never);
  };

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
          title: "Subscription unavailable",
          message: "This podcast doesn't provide a usable subscription link.",
          tone: "warning",
        });
        return;
      }
      if (subscribingRssUrl || isSubscribing) {
        return;
      }

      setSubscribingRssUrl(rssUrl);
      try {
        await subscribe(rssUrl);
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.subscription.subscribe",
        });
        void showNativeAlert({
          title: "Subscription not added",
          message: getPodcastSubscriptionErrorMessage(error, "subscribe"),
        });
      } finally {
        setSubscribingRssUrl(null);
      }
    },
    [isSubscribing, subscribe, subscribingRssUrl],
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
        title: "Unsubscribe from podcast?",
        message: `Remove “${feed.title}” from subscriptions? Downloaded episodes stay on this device.`,
        confirmLabel: "Unsubscribe",
        role: "destructive",
      });
      if (!confirmed) return;

      try {
        await unsubscribe(feed.id, feed.title);
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.subscription.unsubscribe",
        });
        void showNativeAlert({
          title: "Subscription not removed",
          message: getPodcastSubscriptionErrorMessage(error, "unsubscribe"),
        });
      }
    },
    [unsubscribe],
  );

  const handlePlay = (episodeId: number) => {
    const sourceType =
      activeTab === "favorites" ||
      activeTab === "downloads" ||
      activeTab === "library" ||
      activeTab === "search"
        ? activeTab
        : undefined;
    router.push({
      pathname: "/podcast/player",
      params: {
        episodeId: episodeId.toString(),
        ...(sourceType
          ? {
              sourceType,
              sourceName:
                sourceType.charAt(0).toUpperCase() + sourceType.slice(1),
            }
          : {}),
      },
    });
  };

  const handleDeleteDownload = async (episodeId: number) => {
    await downloadService.deleteDownload(episodeId);
  };

  const handleConfirmDeleteDownload = (
    episodeId: number,
    episodeTitle: string,
  ) => {
    void confirmPodcastDownloadDeletion({
      episodeTitle,
      onConfirm: () => {
        void downloadService.deleteDownload(episodeId);
      },
    });
  };

  const handleCancelDownload = async (episodeId: number) => {
    await downloadService.cancelDownload(episodeId);
  };

  const handleRetryDownload = async (episodeId: number) => {
    await downloadService.retryDownload(episodeId);
  };

  const handleToggleFavorite = async (
    episodeId: number,
    nextFavorite: boolean,
  ) => {
    try {
      setRemovingFavorite((prev) => ({ ...prev, [episodeId]: true }));
      if (nextFavorite) {
        await addFavorite(episodeId);
      } else {
        await removeFavorite(episodeId);
      }
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Favorite not updated",
            message: nextFavorite
              ? "We couldn't add this episode to favorites. Try again."
              : "We couldn't remove this episode from favorites. Try again.",
          },
          { operation: "podcast.favorite.update" },
        ),
      );
    } finally {
      setRemovingFavorite((prev) => ({ ...prev, [episodeId]: false }));
    }
  };

  const handleAddToPlaylist = async (episodeId: number) => {
    setPlaylistTargetEpisodeId(episodeId);
    setPlaylistFeedback(null);
    try {
      setPlaylists(await getPlaylists());
      setPlaylistModalOpen(true);
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Playlists unavailable",
            message: "We couldn't load your playlists. Try again.",
          },
          { operation: "podcast.playlists.load_for_episode" },
        ),
      );
    }
  };

  const handleSelectPlaylist = async (playlistId: string) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;
    try {
      setPlaylistSaving(true);
      await addEpisodeToPlaylist(playlistId, playlistTargetEpisodeId);
      setPlaylists(await getPlaylists());
      setPlaylistFeedback(null);
    } catch (error) {
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Episode not added",
            message: "We couldn't add this episode to the playlist. Try again.",
          },
          { operation: "podcast.playlist.episode_add" },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleCreatePlaylistFromModal = async (name: string) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;
    try {
      setPlaylistSaving(true);
      await createPlaylistWithEpisode(name, playlistTargetEpisodeId);
      setPlaylists(await getPlaylists());
      setPlaylistFeedback(null);
    } catch (error) {
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Playlist not created",
            message: "The playlist wasn't created. Try again.",
          },
          { operation: "podcast.playlist.create_with_episode" },
        ).message,
      );
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleOpenIntensive = (episode: PodcastEpisode) => {
    void openIntensiveListening(episode);
  };

  const handleCreatePlaylist = async (name: string) => {
    const playlist = await createPlaylist(name);
    await loadPlaylists();
    router.push(`/podcast/playlist/${playlist.id}`);
  };

  const handleDeletePlaylist = useCallback(
    async (playlist: PodcastPlaylist) => {
      try {
        await deletePlaylist(playlist.id, playlist.name);
        setPlaylists((current) =>
          current.filter((item) => item.id !== playlist.id),
        );
      } catch (error) {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              title: "Playlist not deleted",
              message: "The playlist wasn't deleted. Try again.",
            },
            { operation: "podcast.playlist.delete" },
          ),
        );
      }
    },
    [],
  );

  const handleExportOpml = async () => {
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
          dialogTitle: "Share podcast subscriptions",
        });
      } else {
        showNativeNotice({
          title: "Sharing unavailable",
          message:
            "Your subscriptions were not shared. Enable a sharing app, then try again.",
          tone: "warning",
          durationMs: 6000,
        });
      }
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Subscriptions not exported",
            message:
              "We couldn't export your subscriptions. Try again when you're ready.",
          },
          { operation: "podcast.subscriptions.export" },
        ),
      );
    } finally {
      setExporting(false);
    }
  };

  const handleImportOpml = async () => {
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
      setImportStatusText("Importing subscriptions…");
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
            {
              title: "Subscriptions not imported",
              message:
                "We couldn't import your subscriptions. Your existing library was not changed.",
            },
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
          title: "Podcast subscriptions",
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
        showNativeNotice({
          title: "Subscriptions imported",
          message: "Refresh the podcast library to see all changes.",
          tone: "warning",
          durationMs: 6000,
        });
      }
      setImportStatusText("Import complete");
    } catch (error) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            title: "Import interrupted",
            message:
              "We couldn't finish the import. Refresh your library before trying again.",
          },
          { operation: "podcast.subscriptions.import" },
        ),
      );
    } finally {
      setImporting(false);
      setImportStatusText("");
    }
  };

  const handleSubmitSearch = async () => {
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
        title: "Podcast link not valid",
        message: PODCAST_FEED_URL_INVALID_MESSAGE,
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
              title: "Podcast couldn't be opened",
              message:
                "We couldn't read that podcast feed. Check the link and try again.",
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
  };

  const renderFavoriteEpisodeRow = (
    item: PodcastFavoriteItem,
    showFeedTitle: boolean,
  ) => {
    const episodeId = item.episode.id;
    const isCurrent = currentPodcastEpisode?.id === episodeId;
    const isOffline = downloadedEpisodeIdSet.has(episodeId);
    const episodeWithFeedArtwork = withFeedImageFallback(
      item.episode,
      resolvePodcastArtworkImageUrl(item.feed, resolveAssetUrl),
    );

    return (
      <PodcastHomeFavoriteEpisodeRow
        artworkUris={resolvePodcastEpisodeArtworkImageUrls(
          item.episode,
          item.feed,
          resolveAssetUrl,
        )}
        favoriteBusy={Boolean(removingFavorite[episodeId])}
        feedTitle={showFeedTitle ? item.feed.title : undefined}
        isCurrent={isCurrent}
        isCurrentAndBuffering={isCurrent && isCurrentPodcastBuffering}
        isCurrentAndPlaying={isCurrent && isCurrentPodcastPlaying}
        isOffline={isOffline}
        onAddToPlaylist={() => void handleAddToPlaylist(episodeId)}
        onOpenIntensive={() => handleOpenIntensive(episodeWithFeedArtwork)}
        onPress={() => handlePlay(episodeId)}
        onRemoveFavorite={() => void handleToggleFavorite(episodeId, false)}
        onToggleDownload={() => {
          if (isOffline) {
            void handleDeleteDownload(episodeId);
          } else {
            void downloadService.downloadEpisode(episodeWithFeedArtwork);
          }
        }}
        testID={`favorite-episode-row-${episodeId}`}
        title={item.episode.title}
      />
    );
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      edges={["top", "left", "right"]}
      style={surfaceStyles.page}
    >
      <View
        className="border-b bg-surface-canvas px-4 pb-2"
        style={surfaceStyles.headerBorder}
      >
        <View className="mb-2 flex-row items-start">
          {isFromNavPodcastSource ? (
            <HeaderBackButton
              accessibilityLabel="Back to Home"
              className="-ml-2 mr-1"
              onPress={() => router.dismissTo(mobileRoutes.tabHome() as never)}
              testID="podcast-home-back-button"
            />
          ) : null}

          <View className="flex-1">
            <Text className="text-text-primary text-2xl font-bold font-serif">
              Podcast
            </Text>
            <Text className="mt-0.5 text-text-muted text-xs uppercase">
              Audio Learning
            </Text>
          </View>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {topTabMeta.map(({ key, label, Icon }) => {
            const active = activeTab === key;
            return (
              <TouchableOpacity
                key={key}
                className={`mr-2 border-b-2 px-2.5 py-2 ${active ? "border-action-primary-bg" : "border-transparent"}`}
                style={
                  active ? styles.tabActiveBorder : styles.tabInactiveBorder
                }
                onPress={() => switchTab(key)}
              >
                <View className="flex-row items-center">
                  <Icon
                    size={14}
                    color={
                      active ? colorTokens.text.primary : colorTokens.text.muted
                    }
                  />
                  <Text
                    className={`ml-1.5 text-[11px] font-bold uppercase ${active ? "text-action-primary-bg" : "text-text-muted"}`}
                  >
                    {label}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {activeTab === "library" ? (
        <View className="flex-1 px-4 pt-4">
          <FlatList
            key="podcast-library-grid"
            data={sortedSubscriptions}
            numColumns={2}
            keyExtractor={(item) => item.id.toString()}
            columnWrapperStyle={styles.libraryColumnWrapper}
            contentContainerStyle={styles.libraryListContent}
            showsVerticalScrollIndicator={false}
            ListHeaderComponent={
              <>
                <View className="mb-3 flex-row items-center justify-between">
                  <Text className="text-text-muted text-xs">
                    {subscriptions.length} subscriptions
                  </Text>
                  <View className="flex-row items-center">
                    <IconButton
                      accessibilityLabel="Refresh podcast library"
                      onPress={handleRefreshLibrary}
                      className="mr-2 h-8 w-8 rounded-full"
                      icon={
                        <RefreshCw size={14} color={colorTokens.text.muted} />
                      }
                    />
                    <IconButton
                      accessibilityLabel="Import podcast subscriptions"
                      onPress={handleImportOpml}
                      disabled={importing}
                      className="mr-2 h-8 w-8 rounded-full"
                      icon={<Upload size={14} color={colorTokens.text.muted} />}
                    />
                    <IconButton
                      accessibilityLabel="Export podcast subscriptions"
                      onPress={handleExportOpml}
                      disabled={exporting}
                      className="h-8 w-8 rounded-full"
                      icon={
                        exporting ? (
                          <ActivityIndicator
                            size="small"
                            color={colorTokens.text.muted}
                          />
                        ) : (
                          <Download size={14} color={colorTokens.text.muted} />
                        )
                      }
                    />
                  </View>
                </View>

                {recentlyPlayed.length > 0 ? (
                  <View className="mb-5">
                    <View className="mb-2 flex-row items-center">
                      <Clock size={13} color={colorTokens.text.primary} />
                      <Text className="ml-2 text-text-muted text-xs font-bold uppercase">
                        Continue Listening
                      </Text>
                    </View>

                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ paddingRight: 4 }}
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
                            style={surfaceStyles.card}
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
                              />
                              <View
                                className="absolute inset-0"
                                style={styles.recentlyPlayedOverlay}
                              />
                              <View
                                className="absolute bottom-0 left-0 right-0 h-1 overflow-hidden"
                                style={styles.recentlyPlayedProgressTrack}
                              >
                                <View
                                  className="h-full bg-action-primary-bg"
                                  style={{ width: `${Math.max(3, progress)}%` }}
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
                                  ? `${formatClockTime(remaining)} left`
                                  : "Completed"}
                              </Text>
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  </View>
                ) : null}
              </>
            }
            ListEmptyComponent={
              subsLoading ? (
                <View
                  accessible
                  accessibilityRole="progressbar"
                  accessibilityLabel="Loading podcast subscriptions"
                  className="items-center py-10"
                >
                  <ActivityIndicator color={colorTokens.text.primary} />
                </View>
              ) : subscriptionsError ? (
                <SurfaceCard className="items-center px-5 py-10">
                  <Text
                    accessibilityRole="header"
                    className="text-text-primary text-xl font-bold"
                  >
                    Subscriptions unavailable
                  </Text>
                  <Text className="mt-2 text-center text-text-secondary text-sm">
                    We couldn't load your podcast subscriptions. Check your
                    connection and try again.
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                    onPress={() => void refetch()}
                  >
                    <View className="flex-row items-center">
                      <RefreshCw size={14} color={colorTokens.text.inverse} />
                      <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">
                        Try Again
                      </Text>
                    </View>
                  </TouchableOpacity>
                </SurfaceCard>
              ) : (
                <SurfaceCard className="items-center px-5 py-10">
                  <View
                    className="rounded-2xl p-4"
                    style={styles.emptyIconSurface}
                  >
                    <Rss size={34} color={colorTokens.text.primary} />
                  </View>
                  <Text className="mt-4 text-text-primary text-xl font-bold">
                    No podcasts yet
                  </Text>
                  <Text className="mt-2 text-center text-text-secondary text-sm">
                    Search for your favorite podcasts or import existing
                    subscriptions.
                  </Text>
                  <TouchableOpacity
                    className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                    onPress={() => switchTab("search")}
                  >
                    <View className="flex-row items-center">
                      <Search size={14} color={colorTokens.text.inverse} />
                      <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">
                        Find Podcasts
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
      ) : activeTab === "search" ? (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-6 flex-row items-center">
            <SearchInput
              className="flex-1 rounded-2xl px-4 py-0"
              style={styles.discoverySearchField}
              testID="podcast-search-field"
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="Search podcasts or paste a feed link…"
              onSubmitEditing={() => {
                void handleSubmitSearch();
              }}
            />
            <IconButton
              accessibilityLabel="Search podcasts"
              onPress={() => {
                void handleSubmitSearch();
              }}
              disabled={searchSubmitBusy}
              className="ml-3 rounded-2xl"
              style={styles.discoverySearchButton}
              icon={
                searchSubmitBusy ? (
                  <ActivityIndicator
                    size="small"
                    color={colorTokens.text.inverse}
                  />
                ) : (
                  <Search size={18} color={colorTokens.text.inverse} />
                )
              }
            />
          </View>

          {podcastCategories.length > 0 ? (
            <View className="mb-6">
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.discoveryCategoryContent}
              >
                <Pressable
                  onPress={() => setSelectedPodcastCategorySlug(null)}
                  className="rounded-full border px-3 py-1.5"
                  style={
                    selectedPodcastCategorySlug === null
                      ? styles.discoveryCategoryActive
                      : styles.discoveryCategoryInactive
                  }
                >
                  <Text
                    className={`text-xs font-bold uppercase ${
                      selectedPodcastCategorySlug === null
                        ? "text-text-inverse"
                        : "text-text-secondary"
                    }`}
                  >
                    All
                  </Text>
                </Pressable>
                {podcastCategories.map((category) => {
                  const active = selectedPodcastCategorySlug === category.slug;
                  return (
                    <Pressable
                      key={category.slug}
                      onPress={() =>
                        setSelectedPodcastCategorySlug(category.slug)
                      }
                      className="rounded-full border px-3 py-1.5"
                      style={
                        active
                          ? styles.discoveryCategoryActive
                          : styles.discoveryCategoryInactive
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
            key={
              isResolvingRssFeed
                ? "rss-resolving"
                : isDiscoverySearchMode
                  ? "search-results"
                  : "search-trending"
            }
            data={visibleDiscoveryItems}
            numColumns={2}
            columnWrapperStyle={styles.libraryColumnWrapper}
            keyExtractor={(item) => `rss-${item.rss_url}`}
            renderItem={renderDiscoveryItem}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.libraryListContent}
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
                      ? "Opening podcast"
                      : "Searching podcasts"
                  }
                  className="items-center py-12"
                >
                  <ActivityIndicator
                    size="large"
                    color={colorTokens.action.primaryBg}
                  />
                  <Text className="mt-3 text-text-muted text-xs font-mono uppercase">
                    {isResolvingRssFeed
                      ? "Opening podcast…"
                      : "Searching podcasts…"}
                  </Text>
                </View>
              ) : discoveryErrorMessage ? (
                <View
                  className="items-center rounded-2xl px-4 py-12"
                  style={styles.discoveryEmptyState}
                >
                  <Text
                    accessibilityRole="header"
                    className="text-center text-text-primary text-base font-semibold"
                  >
                    Podcasts unavailable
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
                    onPress={() =>
                      void (isDiscoverySearchMode
                        ? refetchSearch()
                        : refetchTrending())
                    }
                  >
                    <Text className="text-text-inverse text-[11px] font-bold uppercase">
                      Try Again
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View
                  className="items-center rounded-2xl px-4 py-12"
                  style={styles.discoveryEmptyState}
                >
                  <Text className="text-center text-text-muted text-sm">
                    {isDiscoverySearchMode
                      ? `No podcasts found for "${searchQuery}".`
                      : "No podcasts found"}
                  </Text>
                </View>
              )
            }
          />
        </View>
      ) : activeTab === "downloads" ? (
        <View className="flex-1 px-4 pt-4">
          {activeDownloads.length > 0 ? (
            <View className="mb-4">
              <Text className="mb-2 text-text-muted text-xs font-bold uppercase">
                In Progress
              </Text>
              {activeDownloads.map((item) => (
                <View
                  key={item.episodeId}
                  className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
                  style={styles.neutralBorder}
                >
                  <View className="mr-3 h-11 w-11 items-center justify-center rounded bg-surface-raised">
                    {item.status === "downloading" ? (
                      <Download color={colorTokens.text.primary} size={18} />
                    ) : item.status === "paused" ? (
                      <Pause color={colorTokens.status.warning} size={18} />
                    ) : (
                      <XCircle color={colorTokens.status.error} size={18} />
                    )}
                  </View>
                  <View className="flex-1">
                    <Text
                      className="text-text-primary text-sm font-bold"
                      numberOfLines={1}
                    >
                      {item.episode?.title || `Episode ${item.episodeId}`}
                    </Text>
                    <View className="mt-1 flex-row items-center">
                      <View
                        accessible
                        accessibilityRole="progressbar"
                        accessibilityLabel={`Download progress for ${item.episode?.title || "episode"}`}
                        accessibilityValue={{
                          min: 0,
                          max: 100,
                          now: Math.round((item.progress || 0) * 100),
                        }}
                        className="mr-2 h-1.5 flex-1 overflow-hidden rounded-full bg-surface-raised"
                      >
                        <View
                          className="h-full rounded-full bg-action-primary-bg"
                          style={{ width: `${(item.progress || 0) * 100}%` }}
                        />
                      </View>
                      <Text className="text-text-muted text-xs font-mono">
                        {Math.round((item.progress || 0) * 100)}%
                      </Text>
                    </View>
                  </View>
                  <View className="ml-2 flex-row items-center gap-1.5">
                    {(item.status === "paused" || item.status === "error") && (
                      <IconButton
                        accessibilityLabel={`Retry download for ${item.episode?.title || "episode"}`}
                        onPress={() => handleRetryDownload(item.episodeId)}
                        icon={
                          <RefreshCw
                            color={colorTokens.status.error}
                            size={16}
                          />
                        }
                        style={statusToViewStyle("danger")}
                      />
                    )}
                    <IconButton
                      accessibilityLabel={`Cancel download for ${item.episode?.title || "episode"}`}
                      onPress={() => handleCancelDownload(item.episodeId)}
                      icon={
                        <XCircle color={colorTokens.status.error} size={16} />
                      }
                      style={statusToViewStyle("danger")}
                    />
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          <FlatList
            data={sortedDownloads}
            keyExtractor={(item) => item.episode.id.toString()}
            contentContainerStyle={{ paddingBottom: 24 }}
            ListEmptyComponent={
              <View className="mt-10 items-center">
                <Text className="text-text-muted text-sm">
                  No downloaded episodes
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              const isFavorite = favoriteEpisodeIdSet.has(item.episode.id);
              const isFinished = !!item.episode.is_finished;
              const isCurrentDownloadEpisode = isSamePodcastEpisodeIdentity(
                currentPodcastEpisode,
                item.episode,
              );
              const isDownloadEpisodeActive = isCurrentDownloadEpisode;
              const currentEpisodeCoverImageUrls = isCurrentDownloadEpisode
                ? resolvePodcastArtworkImageUrls(
                    currentPodcastEpisode,
                    resolveAssetUrl,
                  )
                : [];
              const coverImageUrls = mergeArtworkImageUrls(
                currentEpisodeCoverImageUrls,
                resolveDownloadedEpisodeCoverImageUrls(
                  item.episode.image_url,
                  downloadCoverImageByEpisodeId[item.episode.id],
                  CARD_IMAGE_PLACEHOLDER,
                  resolveAssetUrl,
                ),
              );

              return (
                <TouchableOpacity
                  className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
                  activeOpacity={0.92}
                  onPress={() => handlePlay(item.episode.id)}
                  style={[
                    styles.neutralBorder,
                    isDownloadEpisodeActive ? styles.activeDownloadItem : null,
                  ]}
                >
                  <TouchableOpacity
                    onPress={() => handlePlay(item.episode.id)}
                    className="mr-3 h-12 w-12 overflow-hidden rounded bg-surface-raised"
                    style={[
                      styles.downloadCoverShell,
                      isDownloadEpisodeActive
                        ? styles.activeDownloadCover
                        : null,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={
                      isCurrentPodcastBuffering && isCurrentDownloadEpisode
                        ? "Podcast is loading"
                        : isCurrentPodcastPlaying && isCurrentDownloadEpisode
                          ? "Podcast is playing"
                          : "Play podcast"
                    }
                    accessibilityState={{
                      busy:
                        isCurrentPodcastBuffering && isCurrentDownloadEpisode,
                    }}
                  >
                    <PodcastArtworkImage
                      uris={coverImageUrls}
                      className="h-full w-full"
                    />
                    <View
                      className="absolute inset-0 items-center justify-center"
                      style={
                        isDownloadEpisodeActive
                          ? styles.activeDownloadOverlay
                          : styles.downloadCoverOverlay
                      }
                    >
                      {isCurrentDownloadEpisode && isCurrentPodcastBuffering ? (
                        <ActivityIndicator
                          size="small"
                          color={colorTokens.text.inverse}
                        />
                      ) : isCurrentDownloadEpisode &&
                        isCurrentPodcastPlaying ? (
                        <Pause size={16} color={colorTokens.text.inverse} />
                      ) : isFinished ? (
                        <CheckCircle
                          size={16}
                          color={colorTokens.status.success}
                        />
                      ) : (
                        <PlayCircle
                          size={16}
                          color={colorTokens.text.inverse}
                        />
                      )}
                    </View>
                  </TouchableOpacity>

                  <View className="flex-1">
                    <Text
                      className={`text-sm font-bold ${isFinished ? "text-text-muted" : "text-text-primary"}`}
                      numberOfLines={1}
                    >
                      {item.episode.title}
                    </Text>
                    <View className="mt-1 flex-row flex-wrap items-center gap-2">
                      <Text className="text-text-muted text-xs">
                        {formatDownloadSize(item.size)} •{" "}
                        {formatDuration(
                          (item.episode.duration_seconds || 0) / 60,
                        )}
                        m
                      </Text>
                      {isFinished ? (
                        <View
                          className="flex-row items-center rounded-md border px-2 py-0.5"
                          style={statusToViewStyle("success")}
                        >
                          <CheckCircle
                            size={10}
                            color={colorTokens.status.success}
                          />
                          <Text className="ml-1 text-status-success-fg text-[10px] font-mono uppercase">
                            Completed
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </View>

                  <View className="ml-2 flex-row items-center gap-1.5">
                    <IconButton
                      accessibilityLabel={
                        isFavorite
                          ? "Remove from favorites"
                          : "Add to favorites"
                      }
                      disabled={!!removingFavorite[item.episode.id]}
                      onPress={() =>
                        handleToggleFavorite(item.episode.id, !isFavorite)
                      }
                      style={
                        isFavorite ? statusToViewStyle("danger") : undefined
                      }
                      icon={
                        removingFavorite[item.episode.id] ? (
                          <ActivityIndicator
                            size="small"
                            color={colorTokens.text.muted}
                          />
                        ) : (
                          <Heart
                            size={16}
                            color={
                              isFavorite
                                ? colorTokens.status.error
                                : colorTokens.text.muted
                            }
                            fill={
                              isFavorite ? colorTokens.status.error : "none"
                            }
                          />
                        )
                      }
                    />
                    <IconButton
                      accessibilityLabel="Add episode to playlist"
                      onPress={() => handleAddToPlaylist(item.episode.id)}
                      icon={
                        <ListPlus size={16} color={colorTokens.text.muted} />
                      }
                    />
                    <IconButton
                      accessibilityLabel="Open intensive listening"
                      onPress={() => handleOpenIntensive(item.episode)}
                      icon={
                        <BookOpen
                          size={16}
                          color={colorTokens.action.primaryBg}
                        />
                      }
                      style={statusToViewStyle("primary")}
                    />
                    <IconButton
                      accessibilityLabel="Delete downloaded episode"
                      onPress={() =>
                        handleConfirmDeleteDownload(
                          item.episode.id,
                          item.episode.title,
                        )
                      }
                      icon={
                        <Trash2 size={16} color={colorTokens.status.error} />
                      }
                      style={statusToViewStyle("danger")}
                    />
                  </View>
                </TouchableOpacity>
              );
            }}
          />
        </View>
      ) : activeTab === "favorites" ? (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-3 flex-row gap-2">
            <TouchableOpacity
              accessibilityLabel="By favorite time"
              accessibilityRole="button"
              accessibilityState={{ selected: sortMode === "favorite-time" }}
              onPress={() => setSortMode("favorite-time")}
              style={[
                styles.sortChip,
                sortMode === "favorite-time"
                  ? styles.sortChipActive
                  : styles.sortChipInactive,
              ]}
            >
              <Text
                className={`text-xs ${sortMode === "favorite-time" ? "text-action-primary-bg" : "text-text-muted"}`}
              >
                By favorite time
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel="Group by channel"
              accessibilityRole="button"
              accessibilityState={{ selected: sortMode === "channel-grouped" }}
              onPress={() => setSortMode("channel-grouped")}
              style={[
                styles.sortChip,
                sortMode === "channel-grouped"
                  ? styles.sortChipActive
                  : styles.sortChipInactive,
              ]}
            >
              <Text
                className={`text-xs ${sortMode === "channel-grouped" ? "text-action-primary-bg" : "text-text-muted"}`}
              >
                Group by channel
              </Text>
            </TouchableOpacity>
          </View>

          {favoritesLoading ? (
            <View
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Loading podcast favorites"
              className="items-center py-10"
            >
              <ActivityIndicator color={colorTokens.text.primary} />
            </View>
          ) : favoritesError ? (
            <SurfaceCard className="items-center px-5 py-10">
              <Text
                accessibilityRole="header"
                className="text-text-primary text-xl font-bold"
              >
                Favorites unavailable
              </Text>
              <Text className="mt-2 text-center text-text-secondary text-sm">
                We couldn't load your favorite episodes. Check your connection
                and try again.
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                onPress={() => void refetchFavorites()}
              >
                <View className="flex-row items-center">
                  <RefreshCw size={14} color={colorTokens.text.inverse} />
                  <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">
                    Try Again
                  </Text>
                </View>
              </TouchableOpacity>
            </SurfaceCard>
          ) : sortMode === "favorite-time" ? (
            <FlatList
              data={sortedByFavoriteTime}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={{ paddingBottom: 24 }}
              ListEmptyComponent={
                <View className="mt-10 items-center">
                  <Text className="text-text-muted text-sm">
                    No favorite episodes yet
                  </Text>
                </View>
              }
              renderItem={({ item }) => renderFavoriteEpisodeRow(item, true)}
            />
          ) : (
            <SectionList
              sections={visibleGroupedByFeed}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={{ paddingBottom: 24 }}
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
                  <View className="mr-2 flex-1 flex-row items-center">
                    {collapsedFavoriteFeedIds.has(section.feedId) ? (
                      <ChevronRight size={15} color={colorTokens.text.muted} />
                    ) : (
                      <ChevronDown size={15} color={colorTokens.text.muted} />
                    )}
                    <Text
                      className="ml-1 flex-1 text-text-primary text-sm font-semibold"
                      numberOfLines={1}
                    >
                      {section.title}
                    </Text>
                  </View>
                  <Text className="text-text-muted text-xs">
                    {section.itemCount} favorites
                  </Text>
                </TouchableOpacity>
              )}
              renderItem={({ item }) => renderFavoriteEpisodeRow(item, false)}
            />
          )}
        </View>
      ) : activeTab === "playlists" ? (
        <View className="flex-1 px-4 pt-4">
          <Pressable
            className="mb-3 flex-row items-center justify-between"
            onPress={Keyboard.dismiss}
          >
            <Text className="text-text-muted text-xs">
              {playlists.length} playlists
            </Text>
            <PodcastNewPlaylistButton onPress={() => setCreateOpen(true)} />
          </Pressable>

          <PodcastPlaylistList
            playlists={playlists}
            onDeletePlaylist={handleDeletePlaylist}
          />
        </View>
      ) : null}

      <Modal
        visible={importing}
        transparent
        animationType="fade"
        onRequestClose={() => undefined}
      >
        <View
          accessibilityViewIsModal
          className="flex-1 items-center justify-center px-6"
          style={styles.modalScrimMuted}
        >
          <View
            className="w-full rounded-2xl border border-border-default bg-surface-card p-5"
            style={styles.neutralBorder}
          >
            <View className="flex-row items-center">
              <ActivityIndicator
                accessibilityLabel="Importing podcast subscriptions"
                size="small"
                color={colorTokens.text.primary}
              />
              <Text
                accessibilityLiveRegion="polite"
                className="ml-3 text-text-primary font-semibold"
              >
                {importStatusText || "Importing subscriptions…"}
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
        <View className="flex-1 bg-surface-card">
          <View
            className="flex-row items-center justify-between border-b border-border-default px-4 py-3"
            style={styles.bottomBorderDefault}
          >
            <Text
              accessibilityRole="header"
              className="text-text-primary text-base font-bold"
            >
              Subscription import results
            </Text>
            <TouchableOpacity
              accessibilityLabel="Close subscription import results"
              accessibilityRole="button"
              onPress={() => setImportReport(null)}
            >
              <X size={16} color={colorTokens.text.muted} />
            </TouchableOpacity>
          </View>

          <ScrollView className="flex-1 px-4 py-3">
            {importReport ? (
              <Text className="text-text-secondary text-sm">
                {formatPodcastImportSummary(importReport)}
              </Text>
            ) : null}

            {(importReport?.failed ?? 0) > 0 ? (
              <View className="mt-3">
                <Text
                  accessibilityLiveRegion="polite"
                  accessibilityRole="alert"
                  className="mb-3 text-text-muted text-xs leading-5"
                >
                  Some subscriptions couldn't be imported. Your existing
                  subscriptions were kept.
                </Text>
                {(importReport?.errors || []).map((issue, index) => {
                  const feedHost = getPodcastFeedHost(issue.rss_url);
                  const issueLabel = getPodcastImportIssueLabel(issue.title);
                  return (
                    <View
                      key={`${feedHost ?? issueLabel}-${index}`}
                      className="mb-2 rounded-xl border p-3"
                      style={nativeWindFallbacks.warningSoft}
                    >
                      <Text
                        className="text-text-primary text-sm font-semibold"
                        numberOfLines={1}
                      >
                        {issueLabel}
                      </Text>
                      {feedHost ? (
                        <Text
                          className="mt-1 text-text-muted text-xs"
                          numberOfLines={1}
                        >
                          {feedHost}
                        </Text>
                      ) : null}
                      <Text className="mt-1 text-text-secondary text-xs leading-5">
                        {getPodcastImportIssueMessage(issue.error)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text
                accessibilityLiveRegion="polite"
                className="mt-3 text-text-muted text-xs"
              >
                Your subscriptions are ready.
              </Text>
            )}
          </ScrollView>

          <View
            className="border-t border-border-default px-4 py-3"
            style={styles.topBorderDefault}
          >
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => setImportReport(null)}
              className="items-center rounded-lg border border-border-default bg-surface-raised py-2"
              style={styles.elevatedBorder}
            >
              <Text className="text-text-primary text-xs font-semibold uppercase">
                Close
              </Text>
            </TouchableOpacity>
          </View>
        </View>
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
    </SafeAreaView>
  );
}

export default PodcastHomeScreen;
