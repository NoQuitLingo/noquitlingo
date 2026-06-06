import {
  View,
  ActivityIndicator,
  Text,
  Alert,
  TouchableOpacity,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter, Stack } from "expo-router";
import {
  usePodcastFeedDetailQuery,
  usePodcastMutations,
  useFavoriteEpisodeIds,
} from "@lumoralingo/shared";
import {
  podcastApi,
  type PodcastEpisodeProgressFilter,
} from "@lumoralingo/api";
import { PodcastDetailView } from "../../src/components/podcast/PodcastDetailView";
import { audioService } from "../../src/services/AudioService";
import { ChevronLeft } from "lucide-react-native";
import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
} from "@lumoralingo/store";
import {
  addEpisodeToPlaylist,
  createPlaylistWithEpisode,
  getPlaylists,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { PodcastPlaylistModal } from "../../src/features/podcast/PodcastPlaylistModal";
import { usePodcastIntensiveListeningAction } from "../../src/features/podcast/usePodcastIntensiveListeningAction";
import { STYLE_BORDER_DEFAULT } from "../../src/components/podcast/podcastStyles";
import { mobileRoutes } from "../../src/navigation/routes";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { recordPodcastFeedAccess } from "../../src/utils/podcastFeedAccess";

type RefreshSource = "auto" | "manual";
const ICON_PRIMARY = colorTokens.text.primary;

export default function PodcastDetailScreen() {
  const { id, title } = useLocalSearchParams<{ id: string; title?: string }>();
  const router = useRouter();
  const feedId = parseInt(id, 10);
  const loadingFeedTitle = useMemo(() => {
    const trimmed = typeof title === "string" ? title.trim() : "";
    return trimmed || "podcast";
  }, [title]);
  const PAGE_SIZE = 50;
  const podcastScopeKey = useActiveMobilePersistenceScopeKey();
  const podcastQueryOptions = useMemo(
    () => ({ scopeKey: podcastScopeKey, enabled: Boolean(podcastScopeKey) }),
    [podcastScopeKey],
  );
  const [progressFilter, setProgressFilter] =
    useState<PodcastEpisodeProgressFilter>("all");
  const podcastDetailQueryOptions = useMemo(
    () => ({ ...podcastQueryOptions, progressFilter }),
    [podcastQueryOptions, progressFilter],
  );

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const isMountedRef = useRef(true);
  const activeFeedIdRef = useRef(feedId);
  activeFeedIdRef.current = feedId;
  const hasAutoRefreshedRef = useRef(false);
  const refreshInFlightRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const isBuffering = usePodcastStore((state) => state.isBuffering);

  const { subscribe, unsubscribe, addFavorite, removeFavorite, isSubscribing } =
    usePodcastMutations(podcastQueryOptions);
  const [favoriteLoading, setFavoriteLoading] = useState<
    Record<number, boolean>
  >({});
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [playlistTargetEpisodeId, setPlaylistTargetEpisodeId] = useState<
    number | null
  >(null);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const [playlistFeedbackTone, setPlaylistFeedbackTone] = useState<
    "success" | "error" | "info"
  >("success");
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const playlistCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { ids: favoriteIds } = useFavoriteEpisodeIds(podcastQueryOptions);
  const favoriteIdSet = useMemo(
    () => new Set(Array.isArray(favoriteIds) ? favoriteIds : []),
    [favoriteIds],
  );
  const playbackSourceOrder = useMemo(() => {
    const normalizedQuery = debouncedQuery.trim();
    if (progressFilter === "all" && !normalizedQuery) {
      return undefined;
    }
    return {
      ...(progressFilter !== "all" ? { progress_filter: progressFilter } : {}),
      ...(normalizedQuery ? { query: normalizedQuery } : {}),
    };
  }, [debouncedQuery, progressFilter]);

  const {
    data,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    error,
    refetch,
    fetchNextPage,
  } = usePodcastFeedDetailQuery(
    feedId,
    debouncedQuery,
    PAGE_SIZE,
    podcastDetailQueryOptions,
  );

  const totalEpisodes = data?.total_episodes || 0;

  const upsertEpisodeTranscriptStatus = useCallback(
    (episodeId: number, status: string) => {
      setTranscriptStatus((prev) => ({ ...prev, [episodeId]: status }));
    },
    [],
  );

  const handleRefreshFeed = useCallback(
    async (source: RefreshSource) => {
      if (!Number.isFinite(feedId) || feedId <= 0) return;
      if (refreshInFlightRef.current) return;

      const isAutoRefresh = source === "auto";
      refreshInFlightRef.current = true;
      setRefreshBusy(true);
      try {
        await podcastApi.refreshFeed(feedId);
      } catch {
        if (!isAutoRefresh) {
          Alert.alert("Refresh failed", "Could not refresh this podcast feed.");
        }
      } finally {
        try {
          await refetch();
        } finally {
          refreshInFlightRef.current = false;
          setRefreshBusy(false);
        }
      }
    },
    [feedId, refetch],
  );

  const loadMore = useCallback(async () => {
    if (!hasNextPage || isFetchingNextPage) return;
    await fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(mobileRoutes.podcastRoot() as never);
  }, [router]);

  const isActiveTranscriptPoll = useCallback(
    () => isMountedRef.current && activeFeedIdRef.current === feedId,
    [feedId],
  );

  const { openIntensiveListening } = usePodcastIntensiveListeningAction({
    feedId,
    podcastScopeKey,
    transcriptStatusByEpisodeId: transcriptStatus,
    upsertEpisodeTranscriptStatus,
    isStillActive: isActiveTranscriptPoll,
  });

  useEffect(() => {
    activeFeedIdRef.current = feedId;
    setQuery("");
    setDebouncedQuery("");
    setTranscriptStatus({});
    hasAutoRefreshedRef.current = false;
  }, [feedId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (playlistCloseTimer.current) {
        clearTimeout(playlistCloseTimer.current);
        playlistCloseTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!Number.isFinite(feedId) || feedId <= 0 || !podcastScopeKey) {
      return;
    }
    void recordPodcastFeedAccess(feedId);
  }, [feedId, podcastScopeKey]);

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 300);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [query]);

  useEffect(() => {
    if (!data?.is_subscribed || hasAutoRefreshedRef.current) {
      return;
    }
    hasAutoRefreshedRef.current = true;
    void handleRefreshFeed("auto");
  }, [data?.is_subscribed, handleRefreshFeed]);

  if (error) {
    return (
      <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
        <View
          className="h-14 flex-row items-center px-4 border-b bg-surface-card"
          style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
        >
          <TouchableOpacity onPress={handleBack} className="p-2 -ml-2">
            <ChevronLeft color={ICON_PRIMARY} size={24} />
          </TouchableOpacity>
          <Text className="text-text-primary font-bold ml-2 text-sm flex-1">
            Podcast
          </Text>
        </View>
        <View className="flex-1 justify-center items-center px-4">
          <Text className="text-action-destructive-bg text-center mb-4">{error}</Text>
          <TouchableOpacity
            onPress={handleBack}
            className="bg-surface-card px-6 py-3 rounded-lg"
          >
            <Text className="text-text-primary">Go Back</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (isLoading || !data) {
    return (
      <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
        <View
          className="h-14 flex-row items-center px-4 border-b bg-surface-card"
          style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
        >
          <TouchableOpacity onPress={handleBack} className="p-2 -ml-2">
            <ChevronLeft color={ICON_PRIMARY} size={24} />
          </TouchableOpacity>
          <Text className="text-text-primary font-bold ml-2 text-sm flex-1">
            Podcast
          </Text>
        </View>
        <View className="flex-1 justify-center items-center">
          <ActivityIndicator color={ICON_PRIMARY} size="large" />
          <Text className="text-text-muted mt-4 text-center px-6">
            Loading {loadingFeedTitle}...
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const handleSubscribe = async () => {
    try {
      await subscribe(data.feed.rss_url);
      await refetch();
    } catch (e) {
      console.error(e);
    }
  };

  const handleUnsubscribe = async () => {
    Alert.alert(
      "Unsubscribe Podcast",
      "Are you sure you want to unsubscribe from this podcast? This action cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Unsubscribe",
          style: "destructive",
          onPress: async () => {
            try {
              await unsubscribe(data.feed.id);
              router.replace(mobileRoutes.podcastRoot() as never);
            } catch (e) {
              console.error(e);
            }
          },
        },
      ],
      { cancelable: true },
    );
  };

  const handleAddToPlaylist = async (episodeId: number) => {
    if (playlistCloseTimer.current) {
      clearTimeout(playlistCloseTimer.current);
      playlistCloseTimer.current = null;
    }
    setPlaylistTargetEpisodeId(episodeId);
    setPlaylistFeedback(null);
    setPlaylistFeedbackTone("success");
    setPlaylists(await getPlaylists());
    setPlaylistModalOpen(true);
  };

  const handleClosePlaylistModal = () => {
    if (playlistCloseTimer.current) {
      clearTimeout(playlistCloseTimer.current);
      playlistCloseTimer.current = null;
    }
    setPlaylistFeedback(null);
    setPlaylistModalOpen(false);
  };

  const schedulePlaylistModalClose = () => {
    if (playlistCloseTimer.current) {
      clearTimeout(playlistCloseTimer.current);
    }
    playlistCloseTimer.current = setTimeout(() => {
      setPlaylistFeedback(null);
      setPlaylistModalOpen(false);
      playlistCloseTimer.current = null;
    }, 650);
  };

  const handleSelectPlaylist = async (playlistId: string) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;

    try {
      setPlaylistSaving(true);
      const latestPlaylists = await getPlaylists();
      const existingPlaylist = latestPlaylists.find(
        (playlist) => playlist.id === playlistId,
      );
      const alreadyAdded = existingPlaylist?.items.some(
        (item) => item.episodeId === playlistTargetEpisodeId,
      );
      if (existingPlaylist && alreadyAdded) {
        setPlaylists(latestPlaylists);
        setPlaylistFeedbackTone("info");
        setPlaylistFeedback(`Already in ${existingPlaylist.name}`);
        return;
      }

      const playlist = await addEpisodeToPlaylist(
        playlistId,
        playlistTargetEpisodeId,
      );
      setPlaylists(await getPlaylists());
      setPlaylistFeedbackTone("success");
      setPlaylistFeedback(`Added to ${playlist.name}`);
      schedulePlaylistModalClose();
    } catch (e) {
      console.error(e);
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback("Could not add this episode. Try again.");
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleCreatePlaylistFromModal = async (name: string) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;

    try {
      setPlaylistSaving(true);
      const playlist = await createPlaylistWithEpisode(name, playlistTargetEpisodeId);
      setPlaylists(await getPlaylists());
      setPlaylistFeedbackTone("success");
      setPlaylistFeedback(`Added to ${playlist.name}`);
      schedulePlaylistModalClose();
    } catch (e) {
      console.error(e);
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback("Could not create the playlist. Try again.");
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleToggleFavorite = async (
    episodeId: number,
    nextFavorite: boolean,
  ) => {
    try {
      setFavoriteLoading((prev) => ({ ...prev, [episodeId]: true }));
      if (nextFavorite) {
        await addFavorite(episodeId);
      } else {
        await removeFavorite(episodeId);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setFavoriteLoading((prev) => ({ ...prev, [episodeId]: false }));
    }
  };

  const currentEpisodeId = currentEpisode?.id ?? null;
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        className="h-14 flex-row items-center px-4 border-b bg-surface-card"
        style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
      >
        <TouchableOpacity onPress={handleBack} className="p-2 -ml-2">
          <ChevronLeft color={ICON_PRIMARY} size={24} />
        </TouchableOpacity>
        <Text
          className="text-text-primary font-bold ml-2 text-sm flex-1"
          numberOfLines={1}
        >
          {data.feed.title}
        </Text>
      </View>

      <PodcastDetailView
        data={data}
        isRefreshing={refreshBusy}
        isRefreshDisabled={refreshBusy}
        onRefresh={() => {
          void handleRefreshFeed("manual");
        }}
        onSubscribe={handleSubscribe}
        onUnsubscribe={handleUnsubscribe}
        isSubscribing={isSubscribing}
        query={query}
        onQueryChange={setQuery}
        progressFilter={progressFilter}
        onProgressFilterChange={setProgressFilter}
        totalEpisodes={totalEpisodes}
        hasMore={Boolean(hasNextPage)}
        loadingMore={isFetchingNextPage}
        onLoadMore={() => {
          void loadMore();
        }}
        transcriptStatus={transcriptStatus}
        currentEpisodeId={currentEpisodeId}
        isCurrentEpisodePlaying={isPlaying}
        isCurrentEpisodeBuffering={isBuffering}
        onPlayEpisode={(episode) => {
          void audioService.playEpisode(episode, undefined, "normal", {
            mode: "channel",
            feedId,
            feedTitle: data.feed.title,
            sourceOrder: playbackSourceOrder,
            sourceName: data.feed.title,
            queue: data.episodes,
          });
          router.push(
            mobileRoutes.podcastPlayer(
              episode.id,
              mobileRoutes.podcastFeed(feedId),
            ) as never,
          );
        }}
        onIntensiveEpisode={(episode) => {
          void openIntensiveListening(episode);
        }}
        favoriteEpisodeIds={favoriteIdSet}
        favoriteLoading={favoriteLoading}
        onToggleFavorite={handleToggleFavorite}
        onAddToPlaylist={handleAddToPlaylist}
      />
      <PodcastPlaylistModal
        visible={playlistModalOpen}
        episodeId={playlistTargetEpisodeId ?? undefined}
        playlists={playlists}
        isSaving={playlistSaving}
        feedbackMessage={playlistFeedback}
        feedbackTone={playlistFeedbackTone}
        onClose={handleClosePlaylistModal}
        onCreatePlaylist={handleCreatePlaylistFromModal}
        onSelectPlaylist={handleSelectPlaylist}
      />
    </SafeAreaView>
  );
}
