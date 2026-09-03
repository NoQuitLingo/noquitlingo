import { View, ActivityIndicator, Text, TouchableOpacity } from "react-native";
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
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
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
import { getPodcastSubscriptionErrorMessage } from "../../src/features/podcast/podcastSubscriptionFeedback";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import { mobileRoutes } from "../../src/navigation/routes";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { recordPodcastFeedAccess } from "../../src/utils/podcastFeedAccess";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

export default function PodcastDetailScreen() {
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const { colors, surfaces } = useMobileTheme();
  const { t } = useI18n();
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
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const isMountedRef = useRef(true);
  const activeFeedIdRef = useRef(feedId);
  activeFeedIdRef.current = feedId;
  const refreshInFlightRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const isBuffering = usePodcastStore((state) => state.isBuffering);

  const { subscribe, addFavorite, removeFavorite, isSubscribing } =
    usePodcastMutations(podcastQueryOptions);
  const [favoriteLoading, setFavoriteLoading] = useState<
    Record<number, boolean>
  >({});
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [playlistTargetEpisodeId, setPlaylistTargetEpisodeId] = useState<
    number | null
  >(null);
  const [playlistSaving, setPlaylistSaving] = useState(false);
  const [playlistFeedback, setPlaylistFeedback] =
    useState<MessageDescriptor | null>(null);
  const [playlistFeedbackTone, setPlaylistFeedbackTone] = useState<
    "error" | "info"
  >("info");
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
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
    hasError: error,
    failure,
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

  const handleRefreshFeed = useCallback(async () => {
    if (!Number.isFinite(feedId) || feedId <= 0) return;
    if (refreshInFlightRef.current) return;

    refreshInFlightRef.current = true;
    setRefreshBusy(true);
    let refreshFailureShown = false;
    try {
      await podcastApi.refreshFeed(feedId);
    } catch (error) {
      refreshFailureShown = true;
      void showNativeAlert(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage("podcast:feed.refreshFailedTitle"),
            messageDescriptor: describeMessage(
              "podcast:feed.refreshFailedMessage",
            ),
          },
          { operation: "podcast.feed.refresh" },
        ),
      );
    } finally {
      try {
        await refetch();
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.feed.reload_after_refresh",
          severity: "warning",
        });
        if (!refreshFailureShown) {
          void showNativeAlert({
            title: describeMessage("podcast:feed.reloadFailedTitle"),
            message: describeMessage("podcast:feed.reloadFailedMessage"),
          });
        }
      } finally {
        refreshInFlightRef.current = false;
        setRefreshBusy(false);
      }
    }
  }, [feedId, refetch]);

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
  }, [feedId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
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
    if (!failure) return;
    reportMobileActionFailure(failure, {
      operation: "podcast.feed.load",
    });
  }, [failure]);

  if (error) {
    return (
      <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
        <View
          className="h-14 flex-row items-center px-4 border-b bg-surface-card"
          style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
        >
          <TouchableOpacity
            accessibilityLabel={t("podcast:feed.back")}
            accessibilityRole="button"
            onPress={handleBack}
            className="p-2 -ml-2"
          >
            <ChevronLeft color={colors.text.primary} size={24} />
          </TouchableOpacity>
          <Text
            accessibilityRole="header"
            className="text-text-primary font-bold ml-2 text-sm flex-1"
          >
            {t("podcast:title")}
          </Text>
        </View>
        <View className="flex-1 justify-center items-center px-6">
          <Text
            accessibilityRole="header"
            className="text-text-primary text-lg font-semibold text-center"
          >
            {t("podcast:feed.unavailableTitle")}
          </Text>
          <Text className="text-text-secondary text-center mt-2 mb-4">
            {t("podcast:feed.unavailableMessage")}
          </Text>
          <View className="flex-row gap-3">
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => void refetch()}
              className="bg-action-primary-bg px-4 py-3 rounded-xl"
            >
              <Text className="text-action-primary-fg font-semibold">
                {t("podcast:actions.tryAgain")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={handleBack}
              className="bg-surface-card px-4 py-3 rounded-xl"
            >
              <Text className="text-text-primary font-semibold">
                {t("common:actions.back")}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  if (isLoading || !data) {
    return (
      <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
        <View
          className="h-14 flex-row items-center px-4 border-b bg-surface-card"
          style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
        >
          <TouchableOpacity
            accessibilityLabel={t("podcast:feed.back")}
            accessibilityRole="button"
            onPress={handleBack}
            className="p-2 -ml-2"
          >
            <ChevronLeft color={colors.text.primary} size={24} />
          </TouchableOpacity>
          <Text
            accessibilityRole="header"
            className="text-text-primary font-bold ml-2 text-sm flex-1"
          >
            {t("podcast:title")}
          </Text>
        </View>
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t("podcast:feed.loading")}
          className="flex-1 justify-center items-center"
        >
          <ActivityIndicator color={colors.text.primary} size="large" />
          <Text className="text-text-muted mt-4 text-center px-6">
            {t("podcast:feed.loadingMessage")}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const handleSubscribe = async () => {
    try {
      await subscribe(data.feed.rss_url);
      await refetch();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.subscription.subscribe",
      });
      void showNativeAlert({
        title: describeMessage("podcast:subscription.notAddedTitle"),
        message: getPodcastSubscriptionErrorMessage(error, "subscribe", t),
      });
    }
  };

  const handleAddToPlaylist = async (episodeId: number) => {
    setPlaylistTargetEpisodeId(episodeId);
    setPlaylistFeedback(null);
    try {
      setPlaylists(await getPlaylists());
      setPlaylistModalOpen(true);
    } catch (playlistError) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          playlistError,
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
  };

  const handleClosePlaylistModal = () => {
    setPlaylistFeedback(null);
    setPlaylistModalOpen(false);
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
        setPlaylistFeedback(
          describeMessage("podcast:playlists.alreadyIn", {
            name: existingPlaylist.name,
          }),
        );
        return;
      }

      const episode = data?.episodes.find(
        (item) => item.id === playlistTargetEpisodeId,
      );
      await addEpisodeToPlaylist(playlistId, playlistTargetEpisodeId, {
        title: episode?.title,
        feed_id: data?.feed.id,
        feed_title: data?.feed.title,
      });
      setPlaylists(await getPlaylists());
      setPlaylistFeedback(null);
    } catch (e) {
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          e,
          {
            titleDescriptor: describeMessage(
              "podcast:playlists.episodeNotAddedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.episodeNotAddedMessage",
            ),
          },
          { operation: "podcast.playlist.episode_add" },
        ).messageDescriptor,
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
    } catch (e) {
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          e,
          {
            titleDescriptor: describeMessage(
              "podcast:playlists.notCreatedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.notCreatedMessage",
            ),
          },
          { operation: "podcast.playlist.create_with_episode" },
        ).messageDescriptor,
      );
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
      const episode = data?.episodes.find((item) => item.id === episodeId);
      const activityTarget = {
        title: episode?.title,
        feedId: data?.feed.id,
        feedTitle: data?.feed.title,
      };
      if (nextFavorite) {
        await addFavorite(episodeId, activityTarget);
      } else {
        await removeFavorite(episodeId, activityTarget);
      }
    } catch (e) {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          e,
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
      setFavoriteLoading((prev) => ({ ...prev, [episodeId]: false }));
    }
  };

  const currentEpisodeId = currentEpisode?.id ?? null;
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        className="h-14 flex-row items-center px-4 border-b bg-surface-card"
        style={{ borderBottomColor: STYLE_BORDER_DEFAULT.borderColor }}
      >
        <TouchableOpacity
          accessibilityLabel={t("podcast:feed.back")}
          accessibilityRole="button"
          onPress={handleBack}
          className="p-2 -ml-2"
        >
          <ChevronLeft color={colors.text.primary} size={24} />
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
          void handleRefreshFeed();
        }}
        onSubscribe={handleSubscribe}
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
          // Queue navigation before playback publishes its first store burst.
          router.push(
            mobileRoutes.podcastPlayer(
              episode.id,
              mobileRoutes.podcastFeed(feedId),
            ) as never,
          );
          void audioService.playEpisode(episode, undefined, "normal", {
            mode: "channel",
            feedId,
            feedTitle: data.feed.title,
            sourceOrder: playbackSourceOrder,
            sourceName: data.feed.title,
            queue: data.episodes,
          });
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
