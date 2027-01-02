import { playMobileHaptic } from "../../src/lib/mobileHaptics";
import {
  View,
  ActivityIndicator,
  Platform,
  Text,
  TouchableOpacity,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  useIsFocused,
  useLocalSearchParams,
  useRouter,
  Stack,
} from "expo-router";
import {
  assertReadRefreshSucceeded,
  usePodcastFeedReadModel,
  usePodcastFeedJobs,
  usePodcastMutations,
  useFavoriteEpisodeIds,
  resolveTranscriptStatus,
} from "@noquitlingo/shared";
import {
  podcastApi,
  authService,
  authFetch,
  runWithRequestDeadline,
  type FeedDetailResponse,
  type PodcastEpisodeProgressFilter,
} from "@noquitlingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { PodcastDetailView } from "../../src/components/podcast/PodcastDetailView";
import { PodcastSubscribeButton } from "../../src/features/podcast/PodcastSubscribeButton";
import { audioService } from "../../src/services/AudioService";
import { ChevronLeft } from "lucide-react-native";
import {
  useMemo,
  useState,
  useEffect,
  useRef,
  useCallback,
  useSyncExternalStore,
} from "react";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
} from "@noquitlingo/store";
import {
  addEpisodeToPlaylist,
  createPlaylistWithEpisode,
  getPlaylists,
  removeEpisodeFromPlaylist,
  type PodcastPlaylist,
} from "../../src/utils/podcastPlaylists";
import { PodcastPlaylistModal } from "../../src/features/podcast/PodcastPlaylistModal";
import { upsertPodcastPlaylist } from "../../src/features/podcast/podcastPlaylistState";
import { usePodcastIntensiveListeningAction } from "../../src/features/podcast/usePodcastIntensiveListeningAction";
import { usePodcastTranscriptStatuses } from "../../src/features/podcast/podcastTranscriptRequests";
import { usePodcastStyles } from "../../src/components/podcast/podcastStyles";
import { mobileRoutes } from "../../src/navigation/routes";
import { useActiveMobilePersistenceScopeKey } from "../../src/lib/useActiveMobilePersistenceScopeKey";
import { recordPodcastFeedAccess } from "../../src/utils/podcastFeedAccess";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../src/components/ui/nativeNotice";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";
import { getMobileClientCache } from "../../src/lib/mobileClientCache";
import { mobileStreamingRequest } from "../../src/lib/mobileStreamingRequest";
import { resolvePodcastReadAction } from "../../src/features/podcast/resolvePodcastReadAction";
import { downloadService } from "../../src/services/DownloadService";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import { CacheReadError } from "@noquitlingo/shared/client-cache";

export default function PodcastDetailScreen() {
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const { colors, surfaces } = useMobileTheme();
  const { t, locale } = useI18n();
  const cache = getMobileClientCache();
  const cacheScope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getScope(), [cache]),
  );
  const retainedFeed = useRef<{
    admission: ReturnType<typeof cache.getAdmission>;
    feedId: number;
    locale: string;
    requestKey: string;
    data: FeedDetailResponse;
  } | null>(null);
  const pendingActions = useRef(new Set<AbortController>());
  const transcriptPreparations = useRef(new Map<number, AbortSignal>());
  const [preparingTranscriptEpisodeIds, setPreparingTranscriptEpisodeIds] =
    useState<ReadonlySet<number>>();
  const clearTranscriptPreparations = useCallback(() => {
    if (!transcriptPreparations.current.size) return;
    transcriptPreparations.current.clear();
    setPreparingTranscriptEpisodeIds(undefined);
  }, []);
  const playIntent = useRef(0);
  const scopeEpoch = useRef(0);
  const renderEpoch = scopeEpoch.current;
  useEffect(() => {
    const cancel = () => {
      scopeEpoch.current += 1;
      for (const controller of pendingActions.current) controller.abort();
      pendingActions.current.clear();
    };
    const unsubscribe = cache.subscribe((change) => {
      if (change.kind === "scope" || change.kind === "denied") {
        cancel();
        clearTranscriptPreparations();
      }
      if (
        change.kind === "scope" ||
        change.kind === "denied" ||
        (change.kind === "invalidate" &&
          change.mode !== "refresh" &&
          change.mode !== "repair")
      ) {
        retainedFeed.current = null;
      }
    });
    return () => {
      unsubscribe();
      cancel();
    };
  }, [cache, clearTranscriptPreparations]);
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

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [resolvingEpisodeId, setResolvingEpisodeId] = useState<number | null>(
    null,
  );
  const tracked = usePodcastTranscriptStatuses(podcastScopeKey);
  const isMountedRef = useRef(true);
  const activeFeedIdRef = useRef(feedId);
  activeFeedIdRef.current = feedId;
  const refreshInFlightRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const isBuffering = usePodcastStore((state) => state.isBuffering);

  const { addFavorite, removeFavorite } =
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

  const isFocused = useIsFocused();
  const feedModel = usePodcastFeedReadModel({
    cache,
    request: mobileStreamingRequest,
    feedId,
    locale,
    query: debouncedQuery,
    pageSize: PAGE_SIZE,
    progressFilter,
    pollEpisodeImport: isFocused,
    enabled: Boolean(cacheScope && podcastScopeKey),
    scopeKey: podcastScopeKey,
  });
  const { isLoadingMore: isFetchingNextPage, hasNextPage } = feedModel.data;
  const liveJobs = usePodcastFeedJobs({
    cache,
    request: authFetch,
    // The request owner already checks these jobs, even after a route change.
    // Rejoin discovery on completion, focus or a cold start.
    episodeIds: isFocused
      ? feedModel.data.episodes
          .map((episode) => episode.id)
          .filter(
            (id) => tracked[id] !== "pending" && tracked[id] !== "processing",
          )
      : [],
  });
  const transcriptStatus = useMemo(
    () => ({ ...tracked, ...liveJobs.data.statuses }),
    [tracked, liveJobs.data.statuses],
  );
  const failure =
    feedModel.data.failure ??
    feedModel.data.stateFailure ??
    liveJobs.data.failure;
  const error = Boolean(failure);
  const {
    refresh: refetch,
    loadMore: fetchNextPage,
    retry: retryFeed,
  } = feedModel.actions;
  const retry = useCallback(async () => {
    await Promise.all([
      ...(feedModel.data.failure || feedModel.data.stateFailure
        ? [retryFeed()]
        : []),
      ...(liveJobs.data.failure ? [liveJobs.actions.retry()] : []),
    ]);
  }, [
    feedModel.data.failure,
    feedModel.data.stateFailure,
    retryFeed,
    liveJobs.data.failure,
    liveJobs.actions.retry,
  ]);
  // Only the presentational list consumes these defaults. An unknown preview
  // draws no progress badge and offers no subscription action. Never seed
  // playback/download owners or their queues with this compatibility shape.
  const currentData = useMemo<FeedDetailResponse | undefined>(() => {
    // A durable feed entity does not attest an unacquired filter's membership.
    // Keep the admitted view until this request has matching rows or a complete
    // (possibly empty) collection, rather than replacing it with an empty page.
    if (
      !feedModel.data.feed ||
      (!feedModel.data.episodes.length &&
        feedModel.data.coverage !== "complete")
    )
      return undefined;
    return {
      feed: feedModel.data.feed,
      total_episodes: feedModel.data.totalEpisodes,
      is_subscribed: feedModel.data.isSubscribed ?? false,
      episodes: feedModel.data.episodes.map(
        ({ preview, transcript_available, ...core }) => ({
          ...core,
          position_seconds: preview?.position_seconds ?? 0,
          is_finished: preview?.is_finished ?? false,
          progress_percent: preview?.progress_percent,
          transcript_status: transcript_available ? "completed" : "none",
        }),
      ),
    };
  }, [
    feedModel.data.feed,
    feedModel.data.totalEpisodes,
    feedModel.data.isSubscribed,
    feedModel.data.episodes,
    feedModel.data.coverage,
  ]);

  // Keep only an already admitted view of this feed while another filter loads.
  // This is presentation continuity, never a cache entry for the new filter.
  const requestKey = JSON.stringify([debouncedQuery.trim(), progressFilter]);
  const admission = cache.getAdmission();
  const previousFeed = retainedFeed.current;
  const canRetainFilterView = Boolean(
    !currentData &&
    previousFeed &&
    cacheScope &&
    podcastScopeKey &&
    previousFeed.admission === admission &&
    previousFeed.feedId === feedId &&
    previousFeed.locale === locale &&
    previousFeed.requestKey !== requestKey &&
    (!(feedModel.data.failure instanceof CacheReadError) ||
      ["unavailable", "invalid-response"].includes(
        feedModel.data.failure.code,
      )),
  );
  const data =
    currentData ?? (canRetainFilterView ? previousFeed?.data : undefined);
  if (currentData) {
    retainedFeed.current = {
      admission,
      feedId,
      locale,
      requestKey,
      data: currentData,
    };
  }

  const runCurrentAction = useCallback(
    async (operation: string, work: (signal: AbortSignal) => Promise<void>) => {
      if (
        !cacheScope ||
        cache.getScope() !== cacheScope ||
        renderEpoch !== scopeEpoch.current
      )
        return;
      const controller = new AbortController();
      pendingActions.current.add(controller);
      try {
        await work(controller.signal);
      } catch (actionError) {
        if (!controller.signal.aborted) {
          void showNativeAlert(
            getMobileActionFailureFeedback(
              actionError,
              {
                titleDescriptor: describeMessage(
                  "podcast:feed.unavailableTitle",
                ),
                messageDescriptor: describeMessage(
                  "podcast:feed.unavailableMessage",
                ),
              },
              { operation },
            ),
          );
        }
      } finally {
        pendingActions.current.delete(controller);
      }
    },
    [cache, cacheScope, renderEpoch],
  );

  const totalEpisodes = data?.total_episodes || 0;

  const episodeImportStatus = feedModel.data.feed?.episode_import_status;
  const handleRefreshFeed = useCallback(
    async (retryImport = false) => {
      if (!Number.isFinite(feedId) || feedId <= 0) return;
      if (refreshInFlightRef.current) return;

      refreshInFlightRef.current = true;
      setRefreshBusy(true);
      const epoch = scopeEpoch.current;
      const stillActive = () =>
        isMountedRef.current &&
        activeFeedIdRef.current === feedId &&
        epoch === scopeEpoch.current;
      let refreshFailureShown = false;
      try {
        if (
          retryImport ||
          (episodeImportStatus !== "pending" &&
            episodeImportStatus !== "failed")
        ) {
          await runWithRequestDeadline(
            (signal) =>
              retryImport
                ? podcastApi.retryEpisodeImport(feedId, { signal })
                : podcastApi.refreshFeed(feedId, { signal }),
            15_000,
          );
        }
      } catch (error) {
        if (!stillActive()) return;
        refreshFailureShown = true;
        reportMobileActionFailure(error, {
          operation: "podcast.feed.refresh",
          severity: "warning",
        });
        showRefreshNotice(describeMessage("common:refreshFailures.podcast"));
      } finally {
        if (!stillActive()) return;
        try {
          assertReadRefreshSucceeded(await refetch());
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "podcast.feed.reload_after_refresh",
            severity: "warning",
          });
          if (!refreshFailureShown) {
            if (stillActive())
              showRefreshNotice(
                describeMessage("common:refreshFailures.podcast"),
              );
          }
        } finally {
          if (stillActive()) {
            refreshInFlightRef.current = false;
            setRefreshBusy(false);
          }
        }
      }
    },
    [episodeImportStatus, feedId, refetch],
  );

  const loadMore = useCallback(async () => {
    if (!hasNextPage || isFetchingNextPage) return;
    if (feedModel.data.failure) await retryFeed();
    else await fetchNextPage();
  }, [
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    feedModel.data.failure,
    retryFeed,
  ]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(mobileRoutes.podcastRoot() as never);
  }, [router]);

  const isActiveTranscriptPoll = useCallback(
    () =>
      isMountedRef.current &&
      activeFeedIdRef.current === feedId &&
      renderEpoch === scopeEpoch.current,
    [feedId, renderEpoch],
  );

  const { openIntensiveListening, canTranscribe } =
    usePodcastIntensiveListeningAction({
      feedId,
      podcastScopeKey,
      transcriptStatusByEpisodeId: transcriptStatus,
      isStillActive: isActiveTranscriptPoll,
    });

  useEffect(() => {
    activeFeedIdRef.current = feedId;
    setQuery("");
    setDebouncedQuery("");
    clearTranscriptPreparations();
    setProgressFilter("all");
    refreshInFlightRef.current = false;
    setRefreshBusy(false);
    setResolvingEpisodeId(null);
    setPlaylistModalOpen(false);
    setPlaylistTargetEpisodeId(null);
    setPlaylists([]);
    setFavoriteLoading({});
  }, [feedId, cacheScope, clearTranscriptPreparations]);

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

  if (error && !data) {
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
              onPress={() => void retry()}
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

  if (!data) {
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
          key="podcast-feed-loading"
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

  const handleSelectPlaylist = async (
    playlistId: string,
    shouldInclude: boolean,
  ) => {
    if (playlistSaving || playlistTargetEpisodeId == null) return;
    const isCurrentRuntime = authService.captureRuntimeGuard();

    try {
      setPlaylistSaving(true);
      setPlaylistFeedback(null);
      const episode = data?.episodes.find(
        (item) => item.id === playlistTargetEpisodeId,
      );
      const updatedPlaylist = shouldInclude
        ? await addEpisodeToPlaylist(playlistId, playlistTargetEpisodeId, {
            title: episode?.title,
            feed_id: data?.feed.id,
            feed_title: data?.feed.title,
          })
        : await removeEpisodeFromPlaylist(playlistId, playlistTargetEpisodeId, {
            episodeTitle: episode?.title,
          });
      if (!isCurrentRuntime()) return;
      playMobileHaptic("selection", isCurrentRuntime);
      setPlaylists((current) =>
        upsertPodcastPlaylist(current, updatedPlaylist),
      );
    } catch (e) {
      if (!isCurrentRuntime()) return;
      setPlaylistFeedbackTone("error");
      setPlaylistFeedback(
        getMobileActionFailureFeedback(
          e,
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
        ).messageDescriptor,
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
      setPlaylists((current) => upsertPodcastPlaylist(current, playlist));
      setPlaylistFeedback(null);
      return true;
    } catch (e) {
      if (!isCurrentRuntime()) return false;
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
      return false;
    } finally {
      setPlaylistSaving(false);
    }
  };

  const handleToggleFavorite = async (
    episodeId: number,
    nextFavorite: boolean,
  ) => {
    const current = authService.captureRuntimeGuard();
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
      playMobileHaptic("selection", current);
    } catch (e) {
      playMobileHaptic("error", current);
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

  const currentEpisodeId = resolvingEpisodeId ?? currentEpisode?.id ?? null;
  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaces.page}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Header */}
      <View
        key="podcast-feed-ready-header"
        testID="podcast-channel-header"
        accessible={false}
        accessibilityLabel=""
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
          numberOfLines={1}
        >
          {data.feed.title}
        </Text>
      </View>

      <PodcastDetailView
        data={data}
        isFocused={isFocused}
        channelAction={
          typeof feedModel.data.isSubscribed === "boolean" ? (
            <PodcastSubscribeButton
              feed={data.feed}
              isSubscribed={feedModel.data.isSubscribed}
              onSubscribed={() => void refetch().catch(() => undefined)}
              refreshAction={{
                onPress: () => void handleRefreshFeed(),
                busy: refreshBusy,
                disabled: canRetainFilterView,
              }}
            />
          ) : null
        }
        isRetryingEpisodeImport={refreshBusy}
        onRetryEpisodeImport={
          feedModel.data.isSubscribed
            ? () => void handleRefreshFeed(true)
            : undefined
        }
        isUpdating={canRetainFilterView}
        updateFailed={
          (canRetainFilterView || feedModel.data.hasProvisionalEpisodes) &&
          Boolean(feedModel.data.failure)
        }
        onRetryUpdate={() => {
          void retry();
        }}
        query={query}
        onQueryChange={setQuery}
        progressFilter={progressFilter}
        onProgressFilterChange={setProgressFilter}
        totalEpisodes={totalEpisodes}
        hasMore={!canRetainFilterView && Boolean(hasNextPage)}
        loadingMore={isFetchingNextPage}
        loadMoreFailed={feedModel.data.isLoadMoreError}
        onLoadMore={() => {
          void loadMore();
        }}
        canTranscribe={canTranscribe}
        transcriptStatus={transcriptStatus}
        preparingTranscriptEpisodeIds={preparingTranscriptEpisodeIds}
        currentEpisodeId={currentEpisodeId}
        isCurrentEpisodePlaying={resolvingEpisodeId == null && isPlaying}
        isCurrentEpisodeBuffering={resolvingEpisodeId != null || isBuffering}
        onPlayEpisode={(preview) => {
          const intent = ++playIntent.current;
          setResolvingEpisodeId(preview.id);
          void runCurrentAction("podcast.feed.play", async (signal) => {
            const episode = await resolvePodcastReadAction(preview.id, {
              expectedScope: cacheScope,
              allowDownloadedAudio: true,
              // Pass the scoped record, not the list's compatibility defaults.
              channelEpisode:
                Platform.OS === "android"
                  ? feedModel.data.episodes.find(
                      (row) => row.id === preview.id && row.feed_id === feedId,
                    )
                  : undefined,
              signal,
            });
            if (signal.aborted || intent !== playIntent.current) return;
            router.push(
              mobileRoutes.podcastPlayer(
                episode.id,
                mobileRoutes.podcastFeed(feedId),
              ) as never,
            );
            // Current-list ownership fetches the rest. Never seed autoplay with
            // read-preview progress or credential-stripped audio addresses.
            await audioService.playEpisode(episode, undefined, "normal", {
              mode: "channel",
              feedId,
              feedTitle: data.feed.title,
              sourceOrder: playbackSourceOrder,
              sourceName: data.feed.title,
            });
          }).finally(() => {
            if (intent === playIntent.current && isMountedRef.current)
              setResolvingEpisodeId(null);
          });
        }}
        onDownloadEpisode={(preview) => {
          void runCurrentAction("podcast.feed.download", async (signal) => {
            const episode = await resolvePodcastReadAction(preview.id, {
              expectedScope: cacheScope,
              allowDownloadedAudio: false,
              signal,
            });
            if (!signal.aborted)
              await downloadService.downloadEpisode(episode, true);
          });
        }}
        onIntensiveEpisode={(preview) => {
          const episodeId = preview.id;
          const preparations = transcriptPreparations.current;
          if (preparations.has(episodeId)) return;
          const status = resolveTranscriptStatus(
            transcriptStatus[episodeId] ?? preview.transcript_status,
          );
          if (status === "pending" || status === "processing") {
            showNativeNotice({
              message: describeMessage(
                status === "pending"
                  ? "podcast:transcription.queuedTitle"
                  : "podcast:transcription.processingNotice",
              ),
              tone: "info",
              dedupeKey: `podcast-transcription-busy:${episodeId}`,
            });
            return;
          }

          void runCurrentAction("podcast.feed.intensive", async (signal) => {
            if (status === "completed") {
              // Read-only entry: the player owns scoped transcript restoration
              // and validates playback/progress independently of this preview.
              router.push(
                mobileRoutes.unifiedPlayer("podcast", episodeId) as never,
              );
              return;
            }

            // Acknowledge the tap before the episode and job checks. This is
            // local preparation, not a server-accepted transcription status.
            preparations.set(episodeId, signal);
            setPreparingTranscriptEpisodeIds(new Set(preparations.keys()));
            try {
              const episode = await resolvePodcastReadAction(episodeId, {
                expectedScope: cacheScope,
                allowDownloadedAudio: true,
                signal,
              });
              if (
                !signal.aborted &&
                preparations.get(episodeId) === signal &&
                isActiveTranscriptPoll()
              ) {
                await openIntensiveListening(episode);
              }
            } finally {
              if (preparations.get(episodeId) === signal) {
                preparations.delete(episodeId);
                if (isMountedRef.current) {
                  setPreparingTranscriptEpisodeIds(
                    preparations.size
                      ? new Set(preparations.keys())
                      : undefined,
                  );
                }
              }
            }
          });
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
