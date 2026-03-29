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
  usePodcastMutations,
  useFavoriteEpisodeIds,
} from "@lumoralingo/shared";
import {
  FeedDetailResponse,
  PodcastEpisode,
  podcastApi,
} from "@lumoralingo/api";
import { PodcastDetailView } from "../../src/components/podcast/PodcastDetailView";
import { ChevronLeft, RefreshCw } from "lucide-react-native";
import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
  selectProgress,
  useSettingsStore,
} from "@lumoralingo/store";
import {
  addEpisodeToPlaylist,
  getPlaylists,
} from "../../src/utils/podcastPlaylists";
import { resolveTranscriptStatus } from "../../src/components/podcast/transcriptStatus";
import { STYLE_BORDER_DEFAULT } from "../../src/components/podcast/podcastStyles";

export default function PodcastDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const feedId = parseInt(id, 10);
  const PAGE_SIZE = 50;

  const [data, setData] = useState<FeedDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [totalEpisodes, setTotalEpisodes] = useState(0);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [autoRefreshing, setAutoRefreshing] = useState(false);
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const hasAutoRefreshedRef = useRef(false);
  const hasBootstrappedQueryRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const { position, duration } = usePodcastStore(selectProgress);

  const transcriptionRemoteEnabled = useSettingsStore(
    (state) => state.transcriptionRemoteEnabled,
  );
  const transcriptionRemoteProvider = useSettingsStore(
    (state) => state.transcriptionRemoteProvider,
  );
  const transcriptionRemoteUrl = useSettingsStore(
    (state) => state.transcriptionRemoteUrl,
  );
  const transcriptionRemoteApiKey = useSettingsStore(
    (state) => state.transcriptionRemoteApiKey,
  );
  const transcriptionRemoteAliyunApiKey = useSettingsStore(
    (state) => state.transcriptionRemoteAliyunApiKey,
  );
  const transcriptionRemoteModel = useSettingsStore(
    (state) => state.transcriptionRemoteModel,
  );

  const { subscribe, unsubscribe, addFavorite, removeFavorite, isSubscribing } =
    usePodcastMutations();
  const [favoriteLoading, setFavoriteLoading] = useState<
    Record<number, boolean>
  >({});
  const { ids: favoriteIds } = useFavoriteEpisodeIds();
  const favoriteIdSet = useMemo(
    () => new Set(Array.isArray(favoriteIds) ? favoriteIds : []),
    [favoriteIds],
  );

  const upsertEpisodeTranscriptStatus = useCallback(
    (episodeId: number, status: string) => {
      setTranscriptStatus((prev) => ({ ...prev, [episodeId]: status }));
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          episodes: prev.episodes.map((episode) =>
            episode.id === episodeId
              ? { ...episode, transcript_status: status }
              : episode,
          ),
        };
      });
    },
    [],
  );

  const loadFeed = useCallback(
    async (nextQuery: string, options?: { silent?: boolean }) => {
      if (!Number.isFinite(feedId) || feedId <= 0) return;
      const silent = Boolean(options?.silent);
      try {
        if (silent) {
          setAutoRefreshing(true);
        } else {
          setIsLoading(true);
        }
        setError(null);

        const result = await podcastApi.getFeed(
          feedId,
          PAGE_SIZE,
          0,
          nextQuery,
        );
        setData(result);
        setOffset(result.episodes.length);
        setTotalEpisodes(result.total_episodes || result.episodes.length);
      } catch (e: any) {
        setError(e?.message || "Failed to load podcast feed");
      } finally {
        setIsLoading(false);
        setIsFetching(false);
        setAutoRefreshing(false);
      }
    },
    [feedId],
  );

  const refetch = useCallback(async () => {
    setIsFetching(true);
    await loadFeed(query);
  }, [loadFeed, query]);

  const handleRefreshFeed = useCallback(
    async (silent = false) => {
      if (!Number.isFinite(feedId) || feedId <= 0) return;
      try {
        if (!silent) {
          setIsFetching(true);
        }
        await podcastApi.refreshFeed(feedId);
      } catch {
        if (!silent) {
          Alert.alert("Refresh failed", "Could not refresh this podcast feed.");
        }
      } finally {
        await loadFeed(query, { silent });
      }
    },
    [feedId, loadFeed, query],
  );

  const loadMore = useCallback(async () => {
    if (!data) return;
    if (isLoadingMore || offset >= totalEpisodes) return;

    try {
      setIsLoadingMore(true);
      const result = await podcastApi.getFeed(feedId, PAGE_SIZE, offset, query);
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          episodes: [...prev.episodes, ...result.episodes],
          total_episodes: result.total_episodes,
        };
      });
      setOffset((prev) => prev + result.episodes.length);
      setTotalEpisodes(result.total_episodes || totalEpisodes);
    } finally {
      setIsLoadingMore(false);
    }
  }, [data, feedId, isLoadingMore, offset, query, totalEpisodes]);

  useEffect(() => {
    setQuery("");
    setTranscriptStatus({});
    hasAutoRefreshedRef.current = false;
    hasBootstrappedQueryRef.current = false;
    setIsFetching(true);
    void loadFeed("");
  }, [feedId, loadFeed]);

  useEffect(() => {
    if (!hasBootstrappedQueryRef.current) {
      hasBootstrappedQueryRef.current = true;
      return;
    }
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      setIsFetching(true);
      void loadFeed(query);
    }, 300);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [query, loadFeed]);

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
        const items = await podcastApi.getEpisodesBatch([episodeId]);
        const episodeStatus =
          items?.[0]?.episode?.transcript_status ||
          items?.[0]?.episode?.transcript_status ||
          "none";
        const resolved = resolveTranscriptStatus(episodeStatus);
        upsertEpisodeTranscriptStatus(episodeId, resolved);

        if (resolved === "pending" || resolved === "processing") {
          setTimeout(() => {
            void pollTranscriptStatus(episodeId);
          }, 5000);
          return;
        }

        if (resolved === "completed") {
          Alert.alert(
            "Transcript Ready",
            "You can now open intensive listening mode.",
          );
        }
      } catch {
        // Ignore polling errors
      }
    },
    [upsertEpisodeTranscriptStatus],
  );

  if (error) {
    return (
      <View className="flex-1 justify-center items-center bg-bg-base px-4">
        <Text className="text-accent-danger text-center mb-4">{error}</Text>
        <TouchableOpacity
          onPress={() => router.back()}
          className="bg-bg-surface px-6 py-3 rounded-lg"
        >
          <Text className="text-text-primary">Go Back</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (isLoading || !data) {
    return (
      <View className="flex-1 justify-center items-center bg-bg-base">
        <ActivityIndicator color="#1b1f24" size="large" />
        <Text className="text-text-muted mt-4">Loading feed {feedId}...</Text>
      </View>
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
              router.replace("/podcast");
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
    const status = resolveTranscriptStatus(
      transcriptStatus[episode.id] || episode.transcript_status,
    );

    if (status === "completed") {
      router.push(`/player/podcast/${episode.id}`);
      return;
    }

    if (status === "pending" || status === "processing") {
      Alert.alert(
        "Transcription in progress",
        "Please wait for the transcript to complete.",
      );
      return;
    }

    try {
      upsertEpisodeTranscriptStatus(episode.id, "pending");
      await podcastApi.transcribeEpisode(
        episode.id,
        false,
        transcriptionRemoteEnabled
          ? transcriptionRemoteProvider === "custom"
            ? transcriptionRemoteUrl
            : null
          : null,
        transcriptionRemoteEnabled
          ? transcriptionRemoteProvider === "aliyun_official"
            ? transcriptionRemoteAliyunApiKey
            : transcriptionRemoteProvider === "custom"
              ? transcriptionRemoteApiKey
              : null
          : null,
        transcriptionRemoteEnabled ? transcriptionRemoteProvider : null,
        transcriptionRemoteEnabled &&
          transcriptionRemoteProvider === "aliyun_official"
          ? transcriptionRemoteModel || null
          : null,
      );
      Alert.alert(
        "Transcription started",
        "Audio transcription has started. We will keep checking status in background.",
      );
      void pollTranscriptStatus(episode.id);
    } catch (e: any) {
      upsertEpisodeTranscriptStatus(episode.id, "failed");
      Alert.alert("Failed", e?.message || "Could not start transcription.");
    }
  };

  const currentEpisodeId = currentEpisode?.id ?? null;
  const currentPositionSeconds = Math.max(0, (position || 0) / 1000);
  const currentDurationSeconds = Math.max(0, (duration || 0) / 1000);

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        className="h-14 flex-row items-center px-4 border-b bg-bg-surface"
        style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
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
        totalEpisodes={totalEpisodes}
        hasMore={offset < totalEpisodes}
        loadingMore={isLoadingMore}
        onLoadMore={() => {
          void loadMore();
        }}
        autoRefreshing={autoRefreshing}
        transcriptStatus={transcriptStatus}
        currentEpisodeId={currentEpisodeId}
        isCurrentEpisodePlaying={isPlaying}
        currentPositionSeconds={currentPositionSeconds}
        currentDurationSeconds={currentDurationSeconds}
        onPlayEpisode={(episode) => {
          router.push({
            pathname: "/podcast/player",
            params: { episodeId: episode.id },
          });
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
