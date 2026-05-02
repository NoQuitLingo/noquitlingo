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
  PodcastEpisode,
  podcastApi,
  type PodcastEpisodeProgressFilter,
} from "@lumoralingo/api";
import { PodcastDetailView } from "../../src/components/podcast/PodcastDetailView";
import { audioService } from "../../src/services/AudioService";
import { ChevronLeft, RefreshCw } from "lucide-react-native";
import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import {
  usePodcastStore,
  useDownloadStore,
  selectCurrentEpisode,
  selectIsPlaying,
} from "@lumoralingo/store";
import { downloadService } from "../../src/services/DownloadService";
import {
  addEpisodeToPlaylist,
  getPlaylists,
} from "../../src/utils/podcastPlaylists";
import { resolveTranscriptStatus } from "../../src/components/podcast/transcriptStatus";
import {
  getPodcastTranscriptAction,
  getPodcastTranscriptStartRequirement,
} from "../../src/features/podcast/transcriptionAction";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "../../src/features/podcast/downloadScope";
import { STYLE_BORDER_DEFAULT } from "../../src/components/podcast/podcastStyles";
import { mobileRoutes } from "../../src/navigation/routes";
import { surfaceStyles } from "../../src/styles/surfaces";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { recordPodcastFeedAccess } from "../../src/utils/podcastFeedAccess";

export default function PodcastDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const feedId = parseInt(id, 10);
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
  const [autoRefreshing, setAutoRefreshing] = useState(false);
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const isMountedRef = useRef(true);
  const activeFeedIdRef = useRef(feedId);
  activeFeedIdRef.current = feedId;
  const hasAutoRefreshedRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcriptPollTimersRef = useRef<
    Record<number, ReturnType<typeof setTimeout>>
  >({});

  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const isBuffering = usePodcastStore((state) => state.isBuffering);
  const downloadMap = useDownloadStore((state) => state.downloads);
  const activeDownloadMap = useDownloadStore((state) => state.activeDownloads);

  const { subscribe, unsubscribe, addFavorite, removeFavorite, isSubscribing } =
    usePodcastMutations(podcastQueryOptions);
  const [favoriteLoading, setFavoriteLoading] = useState<
    Record<number, boolean>
  >({});
  const { ids: favoriteIds } = useFavoriteEpisodeIds(podcastQueryOptions);
  const favoriteIdSet = useMemo(
    () => new Set(Array.isArray(favoriteIds) ? favoriteIds : []),
    [favoriteIds],
  );

  const {
    data,
    isLoading,
    isFetching,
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
    async (silent = false) => {
      if (!Number.isFinite(feedId) || feedId <= 0) return;
      if (silent) {
        setAutoRefreshing(true);
      }
      try {
        await podcastApi.refreshFeed(feedId);
      } catch {
        if (!silent) {
          Alert.alert("Refresh failed", "Could not refresh this podcast feed.");
        }
      } finally {
        await refetch();
        if (silent) {
          setAutoRefreshing(false);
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

  const clearTranscriptPollTimers = useCallback(() => {
    Object.values(transcriptPollTimersRef.current).forEach((timer) => {
      clearTimeout(timer);
    });
    transcriptPollTimersRef.current = {};
  }, []);

  const isActiveTranscriptPoll = useCallback(
    (pollFeedId: number) =>
      isMountedRef.current && activeFeedIdRef.current === pollFeedId,
    [],
  );

  useEffect(() => {
    activeFeedIdRef.current = feedId;
    setQuery("");
    setDebouncedQuery("");
    setTranscriptStatus({});
    clearTranscriptPollTimers();
    hasAutoRefreshedRef.current = false;
  }, [clearTranscriptPollTimers, feedId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearTranscriptPollTimers();
    };
  }, [clearTranscriptPollTimers]);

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
    void handleRefreshFeed(true);
  }, [data?.is_subscribed, handleRefreshFeed]);

  const pollTranscriptStatus = useCallback(
    async (episodeId: number) => {
      try {
        const pollFeedId = feedId;
        const items = await podcastApi.getEpisodesBatch([episodeId]);
        if (!isActiveTranscriptPoll(pollFeedId)) {
          return;
        }
        const episodeStatus =
          items?.[0]?.episode?.transcript_status || "none";
        const resolved = resolveTranscriptStatus(episodeStatus);
        upsertEpisodeTranscriptStatus(episodeId, resolved);

        if (resolved === "pending" || resolved === "processing") {
          if (transcriptPollTimersRef.current[episodeId]) {
            clearTimeout(transcriptPollTimersRef.current[episodeId]);
          }
          transcriptPollTimersRef.current[episodeId] = setTimeout(() => {
            void pollTranscriptStatus(episodeId);
          }, 5000);
          return;
        }

        if (transcriptPollTimersRef.current[episodeId]) {
          clearTimeout(transcriptPollTimersRef.current[episodeId]);
          delete transcriptPollTimersRef.current[episodeId];
        }

        if (resolved === "completed") {
          Alert.alert(
            "Transcript Ready",
            "You can now open intensive listening mode.",
          );
        }
      } catch {
        if (!isActiveTranscriptPoll(feedId)) {
          return;
        }
        if (transcriptPollTimersRef.current[episodeId]) {
          clearTimeout(transcriptPollTimersRef.current[episodeId]);
        }
        transcriptPollTimersRef.current[episodeId] = setTimeout(() => {
          void pollTranscriptStatus(episodeId);
        }, 5000);
      }
    },
    [feedId, isActiveTranscriptPoll, upsertEpisodeTranscriptStatus],
  );

  if (error) {
    return (
      <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
        <View
          className="h-14 flex-row items-center px-4 border-b bg-bg-surface"
          style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
        >
          <TouchableOpacity onPress={handleBack} className="p-2 -ml-2">
            <ChevronLeft color="#1b1f24" size={24} />
          </TouchableOpacity>
          <Text className="text-text-primary font-bold ml-2 text-sm flex-1">
            Podcast
          </Text>
        </View>
        <View className="flex-1 justify-center items-center px-4">
          <Text className="text-accent-danger text-center mb-4">{error}</Text>
          <TouchableOpacity
            onPress={handleBack}
            className="bg-bg-surface px-6 py-3 rounded-lg"
          >
            <Text className="text-text-primary">Go Back</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (isLoading || !data) {
    return (
      <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
        <View
          className="h-14 flex-row items-center px-4 border-b bg-bg-surface"
          style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
        >
          <TouchableOpacity onPress={handleBack} className="p-2 -ml-2">
            <ChevronLeft color="#1b1f24" size={24} />
          </TouchableOpacity>
          <Text className="text-text-primary font-bold ml-2 text-sm flex-1">
            Podcast
          </Text>
        </View>
        <View className="flex-1 justify-center items-center">
          <ActivityIndicator color="#1b1f24" size="large" />
          <Text className="text-text-muted mt-4">Loading feed {feedId}...</Text>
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
    const playlists = await getPlaylists();
    if (playlists.length === 0) {
      Alert.alert(
        "No playlists",
        "Create a playlist first from Podcast > Playlists.",
      );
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

  const handleIntensiveEpisode = async (episode: PodcastEpisode) => {
    const actionFeedId = feedId;
    const status = resolveTranscriptStatus(
      transcriptStatus[episode.id] || episode.transcript_status,
    );
    const action = getPodcastTranscriptAction(status);

    if (action.kind === "open") {
      router.push(mobileRoutes.unifiedPlayer("podcast", episode.id) as never);
      return;
    }

    if (action.kind === "wait") {
      Alert.alert(
        "Transcription in progress",
        "Please wait for the transcript to complete.",
      );
      return;
    }

    if (!podcastScopeKey) {
      Alert.alert("Preparing account", "Podcast downloads are still loading.");
      return;
    }

    let downloadedAudio = getScopedPodcastDownload(
      downloadMap,
      episode.id,
      podcastScopeKey,
    );
    const activeDownload = getScopedPodcastActiveDownload(
      activeDownloadMap,
      episode.id,
      podcastScopeKey,
    );
    const startRequirement = getPodcastTranscriptStartRequirement({
      action,
      hasDownloadedAudio: Boolean(downloadedAudio?.localPath),
      hasActiveDownload: Boolean(activeDownload),
    });

    if (startRequirement === "wait-for-download") {
      Alert.alert(
        "Download in progress",
        "Transcription will be available after the audio download finishes.",
      );
      return;
    }

    try {
      if (startRequirement === "download-first") {
        Alert.alert(
          "Downloading audio",
          "We need the downloaded audio file so the transcript matches playback timing.",
        );
        await downloadService.downloadEpisode(episode);
        if (!isActiveTranscriptPoll(actionFeedId)) {
          return;
        }
        downloadedAudio = getScopedPodcastDownload(
          useDownloadStore.getState().downloads,
          episode.id,
          podcastScopeKey,
        );
      }

      if (!downloadedAudio?.localPath) {
        throw new Error("Downloaded podcast audio is unavailable");
      }

      upsertEpisodeTranscriptStatus(episode.id, "pending");
      const response = await podcastApi.startMobileTranscriptionJob(episode.id, {
        fileUri: downloadedAudio.localPath,
        fileName: `${episode.id}.mp3`,
        mimeType: "audio/mpeg",
        force: action.force,
      });
      if (!isActiveTranscriptPoll(actionFeedId)) {
        return;
      }
      const nextStatus = resolveTranscriptStatus(response.status);
      upsertEpisodeTranscriptStatus(episode.id, nextStatus);

      if (nextStatus === "completed") {
        router.push(mobileRoutes.unifiedPlayer("podcast", episode.id) as never);
        return;
      }

      if (nextStatus === "pending" || nextStatus === "processing") {
        void pollTranscriptStatus(episode.id);
      }

      Alert.alert(
        action.kind === "retry" ? "Retry Queued" : "Transcription Queued",
        "We will notify you here when the transcript is ready.",
      );
    } catch (error) {
      if (!isActiveTranscriptPoll(actionFeedId)) {
        return;
      }
      console.error(error);
      upsertEpisodeTranscriptStatus(episode.id, "failed");
      Alert.alert("Failed", "Could not start transcription.");
    }
  };

  const currentEpisodeId = currentEpisode?.id ?? null;

  return (
    <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        className="h-14 flex-row items-center px-4 border-b bg-bg-surface"
        style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
      >
        <TouchableOpacity onPress={handleBack} className="p-2 -ml-2">
          <ChevronLeft color="#1b1f24" size={24} />
        </TouchableOpacity>
        <Text
          className="text-text-primary font-bold ml-2 text-sm flex-1"
          numberOfLines={1}
        >
          {data.feed.title}
        </Text>
        <TouchableOpacity
          onPress={() => {
            void handleRefreshFeed(false);
          }}
          disabled={isFetching}
          className="p-2"
        >
          {isFetching ? (
            <ActivityIndicator size="small" color="#6b7280" />
          ) : (
            <RefreshCw color="#6b7280" size={18} />
          )}
        </TouchableOpacity>
      </View>

      <PodcastDetailView
        data={data}
        isRefreshing={isFetching || autoRefreshing}
        onRefresh={() => {
          void handleRefreshFeed(false);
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
        autoRefreshing={autoRefreshing}
        transcriptStatus={transcriptStatus}
        currentEpisodeId={currentEpisodeId}
        isCurrentEpisodePlaying={isPlaying}
        isCurrentEpisodeBuffering={isBuffering}
        onPlayEpisode={(episode) => {
          void audioService.playEpisode(episode);
          router.push(
            mobileRoutes.podcastPlayer(
              episode.id,
              mobileRoutes.podcastFeed(feedId),
            ) as never,
          );
        }}
        onIntensiveEpisode={handleIntensiveEpisode}
        favoriteEpisodeIds={favoriteIdSet}
        favoriteLoading={favoriteLoading}
        onToggleFavorite={handleToggleFavorite}
        onAddToPlaylist={handleAddToPlaylist}
      />
    </SafeAreaView>
  );
}
