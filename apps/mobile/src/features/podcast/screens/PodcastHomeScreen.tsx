import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  SectionList,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  TouchableWithoutFeedback,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import {
  usePodcastCategories,
  usePodcastSearch,
  useSubscriptions,
  useTrendingPodcasts,
} from "@lumoralingo/shared";
import { podcastApi, type PodcastEpisode, type PodcastFeed } from "@lumoralingo/api";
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
import { PodcastPlaylistList } from "../PodcastPlaylistList";
import { getPodcastSubscriptionErrorMessage } from "../podcastSubscriptionFeedback";
import { usePodcastIntensiveListeningAction } from "../usePodcastIntensiveListeningAction";
import {
  ChevronLeft,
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
  Plus,
} from "lucide-react-native";
import { IconButton, SearchInput, SurfaceCard } from "../../../components/ui";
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
  resolveDownloadedEpisodeCoverImageUrls,
  normalizeTopTab,
  readStringParam,
  sortFavoritesByFavoriteTime,
  type PodcastTopTab,
  type RecentlyPlayedItem,
} from "../podcastHomeHelpers";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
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
  baseBorder: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
  },
  libraryColumnWrapper: {
    justifyContent: "space-between",
  },
  libraryListContent: {
    paddingBottom: 24,
  },
  discoveryColumnWrapper: {
    justifyContent: "space-between",
  },
  discoveryListContent: {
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
  sortChipActive: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.action.primaryBg,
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
  modalScrim: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.6),
  },
  modalScrimMuted: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.4),
  },
  modalScrimStrong: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.5),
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
  const [selectedPodcastCategoryId, setSelectedPodcastCategoryId] = useState<
    string | null
  >(null);
  const downloadScopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey: downloadScopeKey, enabled: Boolean(downloadScopeKey) }),
    [downloadScopeKey],
  );
  const podcastDiscoveryQueryOptions = useMemo(
    () => ({
      ...podcastQueryOptions,
      category: selectedPodcastCategoryId,
      enabled: podcastQueryOptions.enabled && activeTab === "search",
    }),
    [activeTab, podcastQueryOptions, selectedPodcastCategoryId],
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
    refetch,
  } = useSubscriptions(podcastQueryOptions);
  const { categories: podcastCategories } = usePodcastCategories(
    podcastDiscoveryQueryOptions,
  );
  const { trending, isLoading: trendingLoading } = useTrendingPodcasts(
    20,
    podcastDiscoveryQueryOptions,
  );
  const {
    results: searchResults,
    isLoading: searchLoading,
    error: searchError,
  } = usePodcastSearch(searchQuery, podcastDiscoveryQueryOptions);
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);
  const currentPodcastEpisode = usePodcastStore(selectCurrentEpisode);
  const isCurrentPodcastPlaying = usePodcastStore(selectIsPlaying);
  const isCurrentPodcastBuffering = usePodcastStore((state) => state.isBuffering);
  const { items: favoriteItems, isLoading: favoritesLoading } =
    usePodcastFavorites(200, 0, podcastQueryOptions);
  const {
    subscribe,
    unsubscribe,
    addFavorite,
    removeFavorite,
    isSubscribing,
  } = usePodcastMutations(podcastQueryOptions);
  const selectedPodcastCategory = useMemo(
    () =>
      podcastCategories.find(
        (category) => category.id === selectedPodcastCategoryId,
      ) ?? null,
    [podcastCategories, selectedPodcastCategoryId],
  );
  const isDiscoverySearchMode = searchQuery.trim().length > 0;
  const discoveryItems = isDiscoverySearchMode ? searchResults : trending;
  const discoveryLoading = isDiscoverySearchMode
    ? searchLoading
    : trendingLoading;
  const discoveryTitle = isDiscoverySearchMode
    ? "Search Results"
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
  const [playlistName, setPlaylistName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<PodcastPlaylist | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [recentlyPlayed, setRecentlyPlayed] = useState<RecentlyPlayedItem[]>([]);
  const [recentlyPlayedLoading, setRecentlyPlayedLoading] = useState(false);
  const [downloadCoverImageByEpisodeId, setDownloadCoverImageByEpisodeId] =
    useState<Record<number, string>>({});
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const [importStatusText, setImportStatusText] = useState("");
  const [importReport, setImportReport] = useState<{
    imported: number;
    skipped: number;
    failed: number;
    total: number;
    errors?: Array<{ title?: string; rss_url: string; error: string }>;
  } | null>(null);
  const isMountedRef = useRef(true);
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
    () => getVisibleFavoriteFeedSections(groupedByFeed, collapsedFavoriteFeedIds),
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
      console.warn("Failed to load playlists:", error);
    }
  }, []);

  const loadSubscriptionAccessCounts = useCallback(async () => {
    setSubscriptionAccessCounts(await getPodcastFeedAccessCounts());
  }, []);

  const sortedSubscriptions = useMemo(
    () => sortPodcastFeedsByAccessCount(subscriptions, subscriptionAccessCounts),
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
    !subsLoading && !subscriptionsError;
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
      console.warn(
        "[PodcastHome] Failed to refresh downloaded episode metadata",
        error,
      );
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
      setRecentlyPlayedLoading(true);
      const payload = (await podcastApi.getRecentlyPlayed()) as unknown;
      setRecentlyPlayed(
        filterRecentlyPlayedItems(
          normalizeRecentlyPlayedItems(payload, resolveAssetUrl),
        ),
      );
    } catch {
      setRecentlyPlayed([]);
    } finally {
      setRecentlyPlayedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab !== "library") {
      return;
    }
    void loadRecentlyPlayed();
  }, [activeTab, loadRecentlyPlayed]);

  const cardWidth = Math.max(150, (viewportWidth - 32 - 8) / 2);
  const discoveryCardWidth = Math.max(
    148,
    Math.floor((viewportWidth - 32 - 12) / 2),
  );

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
        Alert.alert(
          "Subscription unavailable",
          "This podcast does not provide a valid RSS feed.",
        );
        return;
      }
      if (subscribingRssUrl || isSubscribing) {
        return;
      }

      setSubscribingRssUrl(rssUrl);
      try {
        await subscribe(rssUrl);
      } catch (error) {
        Alert.alert(
          "Couldn't subscribe",
          getPodcastSubscriptionErrorMessage(error, "subscribe"),
        );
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
          width={discoveryCardWidth}
          onPress={openFeed}
          onSubscribePress={handleDiscoverySubscribe}
          isSubscribed={isDiscoveryItemSubscribed(item)}
          isSubscriptionPending={
            Boolean(rssUrl) && subscribingRssUrl === rssUrl
          }
          isSubscriptionDisabled={
            Boolean(subscribingRssUrl) || isSubscribing
          }
        />
      );
    },
    [
      discoveryCardWidth,
      handleDiscoverySubscribe,
      isDiscoveryItemSubscribed,
      isSubscribing,
      openFeed,
      subscribingRssUrl,
    ],
  );

  const handleLibraryFeedUnsubscribe = useCallback(
    (feed: PodcastFeed) => {
      Alert.alert(
        "Unsubscribe Podcast",
        `Unsubscribe from ${feed.title}?`,
        [
          {
            text: "Unsubscribe",
            style: "destructive",
            onPress: async () => {
              try {
                await unsubscribe(feed.id);
              } catch (error) {
                Alert.alert(
                  "Couldn't unsubscribe",
                  getPodcastSubscriptionErrorMessage(error, "unsubscribe"),
                );
              }
            },
          },
          { text: "Cancel", style: "cancel" },
        ],
        { cancelable: true },
      );
    },
    [unsubscribe],
  );

  const handlePlay = (episodeId: number) => {
    router.push({
      pathname: "/podcast/player",
      params: { episodeId: episodeId.toString() },
    });
  };

  const handleDeleteDownload = async (episodeId: number) => {
    await downloadService.deleteDownload(episodeId);
  };

  const handleConfirmDeleteDownload = (episodeId: number, episodeTitle: string) => {
    confirmPodcastDownloadDeletion({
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
    } finally {
      setRemovingFavorite((prev) => ({ ...prev, [episodeId]: false }));
    }
  };

  const handleAddToPlaylist = async (episodeId: number) => {
    const playlists = await getPlaylists();
    if (playlists.length === 0) {
      Alert.alert("No playlists", "Create a playlist first from Podcast > Playlists.");
      return;
    }

    Alert.alert(
      "Add to playlist",
      "Choose destination",
      [
        ...playlists.slice(0, 6).map((playlist) => ({
          text: playlist.name,
          onPress: async () => {
            await addEpisodeToPlaylist(playlist.id, episodeId);
          },
        })),
        { text: "Cancel", style: "cancel" as const },
      ],
      { cancelable: true },
    );
  };

  const handleOpenIntensive = (episode: PodcastEpisode) => {
    void openIntensiveListening(episode);
  };

  const handleCreatePlaylist = async () => {
    const trimmed = playlistName.trim();
    if (!trimmed) return;
    const playlist = await createPlaylist(trimmed);
    setPlaylistName("");
    setCreateOpen(false);
    await loadPlaylists();
    router.push(`/podcast/playlist/${playlist.id}`);
  };

  const handleDeletePlaylist = async () => {
    if (!deleteTarget) return;
    await deletePlaylist(deleteTarget.id);
    setDeleteTarget(null);
    await loadPlaylists();
  };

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
          dialogTitle: "Export Podcast OPML",
        });
      } else {
        Alert.alert("Exported", `OPML saved to ${fileUri}`);
      }
    } catch (e: any) {
      Alert.alert("Export failed", e?.message || "Unknown error");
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
      setImportStatusText("Importing OPML...");
      const report = await podcastApi.importOPMLFromFile(
        asset.uri,
        asset.name || "podcasts.opml",
      );
      setImportReport(report as any);
      setImportStatusText("Import complete");
      await refetch();
      await loadPlaylists();
    } catch (e: any) {
      Alert.alert("Import failed", e?.message || "Unknown error");
    } finally {
      setImporting(false);
      setImportStatusText("");
    }
  };

  const handleSubmitSearch = () => {
    setSearchQuery(searchInput.trim());
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      edges={["top", "left", "right"]}
      style={surfaceStyles.page}
    >
      <View className="border-b bg-surface-canvas px-4 pb-2" style={surfaceStyles.headerBorder}>
        {isFromNavPodcastSource ? (
          <TouchableOpacity
            className="mb-2 mt-1 self-start rounded-lg border border-border-default bg-surface-card px-2.5 py-1.5"
            onPress={() => router.push(mobileRoutes.tabHome() as never)}
            style={surfaceStyles.input}
          >
            <View className="flex-row items-center">
              <ChevronLeft size={14} color={colorTokens.text.secondary} />
              <Text className="ml-1 text-text-secondary text-[10px] font-bold uppercase">
                Back to Podcast Source
              </Text>
            </View>
          </TouchableOpacity>
        ) : null}

        <View className="mb-2">
          <Text className="text-text-primary text-2xl font-bold font-serif">Podcast</Text>
          <Text className="mt-0.5 text-text-muted text-xs uppercase">Audio Learning</Text>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {topTabMeta.map(({ key, label, Icon }) => {
            const active = activeTab === key;
            return (
              <TouchableOpacity
                key={key}
                className={`mr-2 border-b-2 px-2.5 py-2 ${active ? "border-action-primary-bg" : "border-transparent"}`}
                style={active ? styles.tabActiveBorder : styles.tabInactiveBorder}
                onPress={() => switchTab(key)}
              >
                <View className="flex-row items-center">
                  <Icon
                    size={14}
                    color={active ? colorTokens.text.primary : colorTokens.text.muted}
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
                  <Text className="text-text-muted text-xs">{subscriptions.length} subscriptions</Text>
                  <View className="flex-row items-center">
                    <IconButton
                      onPress={() => refetch()}
                      className="mr-2 h-8 w-8 rounded-full"
                      icon={<RefreshCw size={14} color={colorTokens.text.muted} />}
                    />
                    <IconButton
                      onPress={handleImportOpml}
                      className="mr-2 h-8 w-8 rounded-full"
                      icon={<Upload size={14} color={colorTokens.text.muted} />}
                    />
                    <IconButton
                      onPress={handleExportOpml}
                      className="h-8 w-8 rounded-full"
                      icon={
                        exporting ? (
                          <ActivityIndicator size="small" color={colorTokens.text.muted} />
                        ) : (
                          <Download size={14} color={colorTokens.text.muted} />
                        )
                      }
                    />
                  </View>
                </View>

                {!subsLoading && recentlyPlayedLoading ? (
                  <View className="mb-4 items-center py-2">
                    <ActivityIndicator size="small" color={colorTokens.text.primary} />
                  </View>
                ) : recentlyPlayed.length > 0 ? (
                  <View className="mb-5">
                    <View className="mb-2 flex-row items-center">
                      <Clock size={13} color={colorTokens.text.primary} />
                      <Text className="ml-2 text-text-muted text-xs font-bold uppercase">Continue Listening</Text>
                    </View>

                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingRight: 4 }}>
                      {recentlyPlayed.map((item) => {
                        const position = item.episode.position_seconds || 0;
                        const duration = item.episode.duration_seconds || 0;
                        const progress = getRecentlyPlayedProgressPercent(item.episode);
                        const remaining = Math.max(0, duration - position);

                        return (
                          <TouchableOpacity
                            key={`${item.feed.id}-${item.episode.id}`}
                            onPress={() => handlePlay(item.episode.id)}
                            className="mr-3 w-36 overflow-hidden rounded-xl border bg-surface-card"
                            style={surfaceStyles.card}
                          >
                            <View className="relative" style={{ aspectRatio: 1 }}>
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
                              <Text className="text-text-primary text-xs font-semibold" numberOfLines={2}>
                                {item.episode.title}
                              </Text>
                              <Text className="mt-0.5 text-text-muted text-[10px]" numberOfLines={1}>
                                {item.feed.title}
                              </Text>
                              <Text className="mt-1 text-action-primary-bg text-[10px] font-mono uppercase">
                                {remaining > 0 ? `${formatClockTime(remaining)} left` : "Completed"}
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
                <View className="items-center py-10">
                  <ActivityIndicator color={colorTokens.text.primary} />
                </View>
              ) : (
                <SurfaceCard className="items-center px-5 py-10">
                  <View className="rounded-2xl p-4" style={styles.emptyIconSurface}>
                    <Rss size={34} color={colorTokens.text.primary} />
                  </View>
                  <Text className="mt-4 text-text-primary text-xl font-bold">No podcasts yet</Text>
                  <Text className="mt-2 text-center text-text-secondary text-sm">
                    Search for your favorite podcasts or import existing subscriptions.
                  </Text>
                  <TouchableOpacity
                    className="mt-5 rounded-xl bg-action-primary-bg px-4 py-2.5"
                    onPress={() => switchTab("search")}
                  >
                    <View className="flex-row items-center">
                      <Search size={14} color={colorTokens.text.inverse} />
                      <Text className="ml-1.5 text-text-inverse text-[11px] font-bold uppercase">Find Podcasts</Text>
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
              placeholder="Search podcasts..."
              onSubmitEditing={handleSubmitSearch}
            />
            <IconButton
              accessibilityLabel="Search podcasts"
              onPress={handleSubmitSearch}
              disabled={discoveryLoading}
              className="ml-3 rounded-2xl"
              style={styles.discoverySearchButton}
              icon={
                discoveryLoading ? (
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
                  onPress={() => setSelectedPodcastCategoryId(null)}
                  className="rounded-full border px-3 py-1.5"
                  style={
                    selectedPodcastCategoryId === null
                      ? styles.discoveryCategoryActive
                      : styles.discoveryCategoryInactive
                  }
                >
                  <Text
                    className={`text-xs font-bold uppercase ${
                      selectedPodcastCategoryId === null
                        ? "text-text-inverse"
                        : "text-text-secondary"
                    }`}
                  >
                    All
                  </Text>
                </Pressable>
                {podcastCategories.map((category) => {
                  const active = selectedPodcastCategoryId === category.id;
                  return (
                    <Pressable
                      key={category.id}
                      onPress={() =>
                        setSelectedPodcastCategoryId(category.id)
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
                          active
                            ? "text-text-inverse"
                            : "text-text-secondary"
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
            key={isDiscoverySearchMode ? "search-results" : "search-trending"}
            data={discoveryItems}
            numColumns={2}
            columnWrapperStyle={styles.discoveryColumnWrapper}
            keyExtractor={(item, index) =>
              item.rss_url
                ? `rss-${item.rss_url}`
                : "itunes_id" in item && item.itunes_id
                  ? `itunes-${item.itunes_id}`
                  : `search-${item.title || "unknown"}-${index}`
            }
            renderItem={renderDiscoveryItem}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.discoveryListContent}
            ListHeaderComponent={
              discoveryItems.length > 0 && !discoveryLoading ? (
                <View className="mb-5 flex-row items-center">
                  <View className="mr-3 h-8 w-1.5 rounded-full bg-action-primary-bg" />
                  <Text className="text-text-primary text-xl font-bold font-serif">
                    {discoveryTitle}
                  </Text>
                </View>
              ) : null
            }
            ListEmptyComponent={
              discoveryLoading ? (
                <View className="items-center py-12">
                  <ActivityIndicator
                    size="large"
                    color={colorTokens.action.primaryBg}
                  />
                  <Text className="mt-3 text-text-muted text-xs font-mono uppercase">
                    Searching iTunes...
                  </Text>
                </View>
              ) : (
                <View
                  className="items-center rounded-2xl px-4 py-12"
                  style={styles.discoveryEmptyState}
                >
                  <Text className="text-center text-text-muted text-sm">
                    {isDiscoverySearchMode
                      ? searchError || `No results found for "${searchQuery}".`
                      : "No channels found"}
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
              <Text className="mb-2 text-text-muted text-xs font-bold uppercase">In Progress</Text>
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
                    <Text className="text-text-primary text-sm font-bold" numberOfLines={1}>
                      {item.episode?.title || `Episode ${item.episodeId}`}
                    </Text>
                    <View className="mt-1 flex-row items-center">
                      <View className="mr-2 h-1.5 flex-1 overflow-hidden rounded-full bg-surface-raised">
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
                        onPress={() => handleRetryDownload(item.episodeId)}
                        icon={<RefreshCw color={colorTokens.status.error} size={16} />}
                        style={statusToViewStyle("danger")}
                      />
                    )}
                    <IconButton
                      onPress={() => handleCancelDownload(item.episodeId)}
                      icon={<XCircle color={colorTokens.status.error} size={16} />}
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
                <Text className="text-text-muted text-sm">No downloaded episodes</Text>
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
                      isDownloadEpisodeActive ? styles.activeDownloadCover : null,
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
                      busy: isCurrentPodcastBuffering && isCurrentDownloadEpisode,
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
                      ) : isCurrentDownloadEpisode && isCurrentPodcastPlaying ? (
                        <Pause size={16} color={colorTokens.text.inverse} />
                      ) : isFinished ? (
                        <CheckCircle size={16} color={colorTokens.status.success} />
                      ) : (
                        <PlayCircle size={16} color={colorTokens.text.inverse} />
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
                        {formatDownloadSize(item.size)} • {formatDuration((item.episode.duration_seconds || 0) / 60)}m
                      </Text>
                      {isFinished ? (
                        <View
                          className="flex-row items-center rounded-md border px-2 py-0.5"
                          style={statusToViewStyle("success")}
                        >
                          <CheckCircle size={10} color={colorTokens.status.success} />
                          <Text className="ml-1 text-status-success-fg text-[10px] font-mono uppercase">
                            Completed
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </View>

                  <View className="ml-2 flex-row items-center gap-1.5">
                    <IconButton
                      disabled={!!removingFavorite[item.episode.id]}
                      onPress={() =>
                        handleToggleFavorite(item.episode.id, !isFavorite)
                      }
                      style={isFavorite ? statusToViewStyle("danger") : undefined}
                      icon={
                        removingFavorite[item.episode.id] ? (
                          <ActivityIndicator size="small" color={colorTokens.text.muted} />
                        ) : (
                          <Heart
                            size={16}
                            color={isFavorite ? colorTokens.status.error : colorTokens.text.muted}
                            fill={isFavorite ? colorTokens.status.error : "none"}
                          />
                        )
                      }
                    />
                    <IconButton
                      onPress={() => handleAddToPlaylist(item.episode.id)}
                      icon={<ListPlus size={16} color={colorTokens.text.muted} />}
                    />
                    <IconButton
                      onPress={() => handleOpenIntensive(item.episode)}
                      icon={<BookOpen size={16} color={colorTokens.action.primaryBg} />}
                      style={statusToViewStyle("primary")}
                    />
                    <IconButton
                      onPress={() =>
                        handleConfirmDeleteDownload(
                          item.episode.id,
                          item.episode.title,
                        )
                      }
                      icon={<Trash2 size={16} color={colorTokens.status.error} />}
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
              className={`rounded-lg border px-3 py-2 ${sortMode === "favorite-time" ? "border-action-primary-bg bg-surface-card" : "border-border-default bg-surface-card"}`}
              onPress={() => setSortMode("favorite-time")}
              style={sortMode === "favorite-time" ? styles.sortChipActive : styles.sortChipInactive}
            >
              <Text className={`text-xs ${sortMode === "favorite-time" ? "text-action-primary-bg" : "text-text-muted"}`}>
                By favorite time
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className={`rounded-lg border px-3 py-2 ${sortMode === "channel-grouped" ? "border-action-primary-bg bg-surface-card" : "border-border-default bg-surface-card"}`}
              onPress={() => setSortMode("channel-grouped")}
              style={sortMode === "channel-grouped" ? styles.sortChipActive : styles.sortChipInactive}
            >
              <Text className={`text-xs ${sortMode === "channel-grouped" ? "text-action-primary-bg" : "text-text-muted"}`}>
                Group by channel
              </Text>
            </TouchableOpacity>
          </View>

          {favoritesLoading ? (
            <View className="items-center py-10">
              <ActivityIndicator color={colorTokens.text.primary} />
            </View>
          ) : sortMode === "favorite-time" ? (
            <FlatList
              data={sortedByFavoriteTime}
              keyExtractor={(item) => item.episode.id.toString()}
              contentContainerStyle={{ paddingBottom: 24 }}
              ListEmptyComponent={
                <View className="mt-10 items-center">
                  <Text className="text-text-muted text-sm">No favorite episodes yet</Text>
                </View>
              }
              renderItem={({ item }) => {
                const isOffline = downloadedEpisodeIdSet.has(item.episode.id);

                return (
                  <TouchableOpacity
                    className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
                    activeOpacity={0.92}
                    onPress={() => handlePlay(item.episode.id)}
                    style={styles.neutralBorder}
                  >
                    <TouchableOpacity
                      onPress={() => handlePlay(item.episode.id)}
                      className="mr-3 h-12 w-12 overflow-hidden rounded bg-surface-raised"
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
                        className="absolute inset-0 items-center justify-center"
                        style={styles.mediaPlayOverlay}
                      >
                        <PlayCircle size={16} color={colorTokens.text.inverse} />
                      </View>
                    </TouchableOpacity>

                    <View className="flex-1">
                      <Text className="text-text-primary text-sm font-semibold" numberOfLines={2}>
                        {item.episode.title}
                      </Text>
                      <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
                        {item.feed.title}
                      </Text>
                    </View>

                    <View className="ml-2 flex-row items-center gap-1.5">
                      <IconButton
                        disabled={!!removingFavorite[item.episode.id]}
                        onPress={() => handleToggleFavorite(item.episode.id, false)}
                        style={statusToViewStyle("danger")}
                        icon={
                          removingFavorite[item.episode.id] ? (
                            <ActivityIndicator size="small" color={colorTokens.text.muted} />
                          ) : (
                            <Heart
                              size={16}
                              color={colorTokens.status.error}
                              fill={colorTokens.status.error}
                            />
                          )
                        }
                      />
                      <IconButton
                        onPress={() => handleAddToPlaylist(item.episode.id)}
                        icon={<ListPlus size={16} color={colorTokens.text.muted} />}
                      />
                      <IconButton
                        onPress={() =>
                          handleOpenIntensive(
                            withFeedImageFallback(
                              item.episode,
                              resolvePodcastArtworkImageUrl(
                                item.feed,
                                resolveAssetUrl,
                              ),
                            ),
                          )
                        }
                        icon={<BookOpen size={16} color={colorTokens.action.primaryBg} />}
                        style={statusToViewStyle("primary")}
                      />
                      <IconButton
                        onPress={() => {
                          if (isOffline) {
                            void handleDeleteDownload(item.episode.id);
                          } else {
                            void downloadService.downloadEpisode(
                              withFeedImageFallback(
                                item.episode,
                                resolvePodcastArtworkImageUrl(
                                  item.feed,
                                  resolveAssetUrl,
                                ),
                              ),
                            );
                          }
                        }}
                        icon={
                          isOffline ? (
                            <CloudOff size={16} color={colorTokens.status.success} />
                          ) : (
                            <Download size={16} color={colorTokens.text.muted} />
                          )
                        }
                        style={isOffline ? statusToViewStyle("success") : undefined}
                      />
                    </View>
                  </TouchableOpacity>
                );
              }}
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
                    <Text className="ml-1 flex-1 text-text-primary text-sm font-semibold" numberOfLines={1}>
                      {section.title}
                    </Text>
                  </View>
                  <Text className="text-text-muted text-xs">{section.itemCount} favorites</Text>
                </TouchableOpacity>
              )}
              renderItem={({ item }) => (
                <TouchableOpacity
                  className="mb-2 flex-row items-center rounded-xl border border-border-default bg-surface-card p-3"
                  activeOpacity={0.92}
                  onPress={() => handlePlay(item.episode.id)}
                  style={styles.neutralBorder}
                >
                  <TouchableOpacity
                    onPress={() => handlePlay(item.episode.id)}
                    className="mr-3 h-12 w-12 overflow-hidden rounded bg-surface-raised"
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
                      className="absolute inset-0 items-center justify-center"
                      style={styles.mediaPlayOverlay}
                    >
                      <PlayCircle size={16} color={colorTokens.text.inverse} />
                    </View>
                  </TouchableOpacity>

                  <View className="flex-1">
                    <Text className="text-text-primary text-sm font-semibold" numberOfLines={2}>
                      {item.episode.title}
                    </Text>
                  </View>

                  <View className="ml-2 flex-row items-center gap-1.5">
                    <IconButton
                      disabled={!!removingFavorite[item.episode.id]}
                      onPress={() => handleToggleFavorite(item.episode.id, false)}
                      style={statusToViewStyle("danger")}
                      icon={
                        removingFavorite[item.episode.id] ? (
                          <ActivityIndicator size="small" color={colorTokens.text.muted} />
                        ) : (
                          <Heart
                            size={16}
                            color={colorTokens.status.error}
                            fill={colorTokens.status.error}
                          />
                        )
                      }
                    />
                    <IconButton
                      onPress={() => handleAddToPlaylist(item.episode.id)}
                      icon={<ListPlus size={16} color={colorTokens.text.muted} />}
                    />
                    <IconButton
                      onPress={() =>
                        handleOpenIntensive(
                          withFeedImageFallback(
                            item.episode,
                            resolvePodcastArtworkImageUrl(
                              item.feed,
                              resolveAssetUrl,
                            ),
                          ),
                        )
                      }
                      icon={<BookOpen size={16} color={colorTokens.action.primaryBg} />}
                      style={statusToViewStyle("primary")}
                    />
                    <IconButton
                      onPress={() => {
                        const isOffline = downloadedEpisodeIdSet.has(item.episode.id);
                        if (isOffline) {
                          void handleDeleteDownload(item.episode.id);
                        } else {
                          void downloadService.downloadEpisode(
                            withFeedImageFallback(
                              item.episode,
                              resolvePodcastArtworkImageUrl(
                                item.feed,
                                resolveAssetUrl,
                              ),
                            ),
                          );
                        }
                      }}
                      icon={
                        downloadedEpisodeIdSet.has(item.episode.id) ? (
                          <CloudOff size={16} color={colorTokens.status.success} />
                        ) : (
                          <Download size={16} color={colorTokens.text.muted} />
                        )
                      }
                      style={
                        downloadedEpisodeIdSet.has(item.episode.id)
                          ? statusToViewStyle("success")
                          : undefined
                      }
                    />
                  </View>
                </TouchableOpacity>
              )}
            />
          )}
        </View>
      ) : activeTab === "playlists" ? (
        <View className="flex-1 px-4 pt-4">
          <View className="mb-3 flex-row items-center justify-between">
            <Text className="text-text-muted text-xs">{playlists.length} playlists</Text>
            <TouchableOpacity
              onPress={() => setCreateOpen(true)}
              className="rounded-lg border px-3 py-1.5"
              style={statusToViewStyle("primary")}
            >
              <View className="flex-row items-center">
                <Plus size={13} color={colorTokens.text.primary} />
                <Text className="ml-1 text-action-primary-bg text-[11px] font-bold">New</Text>
              </View>
            </TouchableOpacity>
          </View>

          <PodcastPlaylistList
            playlists={playlists}
            onDeletePlaylist={setDeleteTarget}
          />
        </View>
      ) : null}

      <Modal visible={importing} transparent animationType="fade">
        <TouchableWithoutFeedback>
          <View className="flex-1 items-center justify-center px-6" style={styles.modalScrimMuted}>
            <View
              className="w-full rounded-2xl border border-border-default bg-surface-card p-5"
              style={styles.neutralBorder}
            >
              <View className="flex-row items-center">
                <ActivityIndicator size="small" color={colorTokens.text.primary} />
                <Text className="ml-3 text-text-primary font-semibold">
                  {importStatusText || "Importing OPML..."}
                </Text>
              </View>
            </View>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      <Modal visible={!!importReport} transparent animationType="fade">
        <View className="flex-1 items-center justify-center px-5 py-10" style={styles.modalScrimStrong}>
          <View
            className="w-full max-h-full rounded-2xl border border-border-default bg-surface-card"
            style={styles.neutralBorder}
          >
            <View
              className="flex-row items-center justify-between border-b border-border-default px-4 py-3"
              style={styles.bottomBorderDefault}
            >
              <Text className="text-text-primary text-base font-bold">Import Report</Text>
              <TouchableOpacity onPress={() => setImportReport(null)}>
                <X size={16} color={colorTokens.text.muted} />
              </TouchableOpacity>
            </View>

            <ScrollView className="max-h-[420px] px-4 py-3">
              <Text className="text-text-secondary text-sm">
                {importReport?.imported || 0} imported, {importReport?.skipped || 0} skipped, {importReport?.failed || 0} failed (Total: {importReport?.total || 0})
              </Text>

              {(importReport?.errors || []).length > 0 ? (
                <View className="mt-3">
                  {(importReport?.errors || []).map((err, index) => (
                    <View
                      key={`${err.rss_url}-${index}`}
                      className="mb-2 rounded-xl border p-3"
                      style={statusToViewStyle("dangerSoft")}
                    >
                      <Text className="text-text-primary text-sm font-semibold" numberOfLines={1}>
                        {err.title || "Unknown Feed"}
                      </Text>
                      <Text className="mt-1 text-text-muted text-xs" numberOfLines={1}>
                        {err.rss_url}
                      </Text>
                      <Text className="mt-1 text-action-destructive-bg text-xs">Error: {err.error}</Text>
                    </View>
                  ))}
                </View>
              ) : (
                <Text className="mt-3 text-text-muted text-xs">No import errors.</Text>
              )}
            </ScrollView>

            <View
              className="border-t border-border-default px-4 py-3"
              style={styles.topBorderDefault}
            >
              <TouchableOpacity
                onPress={() => setImportReport(null)}
                className="items-center rounded-lg border border-border-default bg-surface-raised py-2"
                style={styles.elevatedBorder}
              >
                <Text className="text-text-primary text-xs font-semibold uppercase">Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={createOpen} transparent animationType="fade">
        <View className="flex-1 items-center justify-center px-6" style={styles.modalScrim}>
          <View
            className="w-full rounded-2xl border border-border-default bg-surface-card p-4"
            style={styles.neutralBorder}
          >
            <View className="mb-3 flex-row items-center justify-between">
              <Text className="text-text-primary font-bold">Create Playlist</Text>
              <TouchableOpacity onPress={() => setCreateOpen(false)}>
                <X size={18} color={colorTokens.text.muted} />
              </TouchableOpacity>
            </View>
            <TextInput
              value={playlistName}
              onChangeText={setPlaylistName}
              className="rounded-lg border border-border-default bg-surface-canvas px-3 py-2 text-text-primary"
              style={styles.baseBorder}
              placeholder="Playlist name"
              placeholderTextColor={colorTokens.text.muted}
            />
            <TouchableOpacity
              onPress={handleCreatePlaylist}
              className="mt-3 items-center rounded-lg border py-2"
              style={statusToViewStyle("primary")}
            >
              <Text className="text-action-primary-bg text-xs font-bold uppercase">Create</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={!!deleteTarget} transparent animationType="fade">
        <View className="flex-1 items-center justify-center px-6" style={styles.modalScrim}>
          <View
            className="w-full rounded-2xl border border-border-default bg-surface-card p-4"
            style={styles.neutralBorder}
          >
            <Text className="mb-2 text-text-primary font-bold">Delete Playlist</Text>
            <Text className="text-text-secondary text-sm">
              Delete "{deleteTarget?.name}"?
            </Text>
            <View className="mt-4 flex-row gap-2">
              <TouchableOpacity
                onPress={() => setDeleteTarget(null)}
                className="flex-1 items-center rounded-lg border border-border-default bg-surface-canvas py-2"
                style={styles.baseBorder}
              >
                <Text className="text-text-secondary text-xs font-bold uppercase">Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleDeletePlaylist}
                className="flex-1 items-center rounded-lg border py-2"
                style={statusToViewStyle("danger")}
              >
                <Text className="text-action-destructive-bg text-xs font-bold uppercase">Delete</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

export default PodcastHomeScreen;
