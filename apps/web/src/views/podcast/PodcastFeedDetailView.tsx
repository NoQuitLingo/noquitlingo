/**
 * Podcast Feed Detail View - Shows episodes with play buttons.
 * Enhanced with offline download support and progress tracking.
 */

import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  authService,
  podcastApi as domainPodcastApi,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import {
  assertReadRefreshSucceeded,
  usePodcastFeedReadModel,
  usePodcastFeedJobs,
} from "@lumoralingo/shared";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
import { podcastDescriptionText } from "./podcastDescription";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import CachedImage from "../../components/CachedImage";
import {
  Link,
  useLocation,
  useParams,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import {
  Loader2,
  Headphones,
  Rss,
  ExternalLink,
  Download,
  AlertCircle,
  Check,
  CheckCheck,
  HardDrive,
  Plus,
  BookOpen,
  Heart,
  ListPlus,
  RefreshCw,
  Search,
} from "lucide-react";
import * as podcastApi from "../../api/podcast";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import {
  addPodcastFavoriteEpisode,
  getPodcastFavoriteEpisodeIds,
  removePodcastFavoriteEpisode,
} from "../../utils/podcastFavorites";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import {
  usePodcast,
  usePodcastPlaybackProgress,
} from "../../context/PodcastContext";
import { useGlobalState } from "../../context/GlobalContext";
import { useToast, Dialog, DialogButton } from "../../components/ui";
import { useScopedToast } from "../../components/ui/Toast";
import PlaylistPickerDialog from "../../components/podcast/PlaylistPickerDialog";
import PodcastBackgroundAmbience from "../../components/podcast/PodcastBackgroundAmbience";
import { PodcastDownloadedButton } from "../../components/podcast/PodcastDownloadedButton";
import {
  PODCAST_EPISODE_ACTION_BUTTON_CLASS,
  PODCAST_EPISODE_ACTION_ICON_CLASS,
} from "../../components/podcast/podcastEpisodeListStyles";
import {
  shouldShowSwipeHint,
  type SwipeAction,
} from "../../components/podcast/episodeSwipeShared";
import {
  dismissTranscriptLongPressHint,
  shouldShowTranscriptLongPressHint,
} from "../../components/podcast/transcriptActionHint";
import { createTranscriptLongPressController } from "../../components/podcast/useTranscriptLongPress";
import {
  getTranscriptDesktopButtonClass,
  getTranscriptActionIconKind,
  getTranscriptActionMeta,
  isTranscriptActiveStatus,
  resolveTranscriptVisualState,
  shouldRenderTranscriptSpinner,
  type TranscriptVisualState,
} from "../../components/podcast/transcriptStatus";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import {
  cacheDesktopLocalPodcastEpisode,
  getLocalPodcastEpisodesBatch,
} from "../../utils/podcastLocalAdapter";
import { resumePendingPodcastLocalTranscriptionJobs } from "./runPodcastLocalTranscriptionFlow";
import { runDesktopPodcastTranscription } from "./runDesktopPodcastTranscription";
import { resolveLocalOnlyTranscriptStatus } from "./podcastTranscriptionJobs";
import { getTerminalDownloadMessage } from "./podcastDownloadPresentation";
import {
  createTranscriptActionController,
  type TranscriptConfirmRequest,
} from "./transcriptActionBehavior";
import {
  filterPodcastEpisodesForPlaybackQueue,
  resolveEpisodeProgressSnapshot,
  type EpisodeProgressFilter,
} from "./podcastFeedProgressFilter";
import { resolvePodcastEpisodePlayAction } from "./podcastPlaybackAction";
import PodcastEpisodeListItem from "./PodcastEpisodeListItem";
import { getEmptyEpisodeMessage, getErrorMessage } from "./podcastFeedFormat";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import {
  resolveListCoverImageUrl,
  resolvePodcastEpisodeListCover,
} from "../../utils/coverResource";
import { preparePodcastArtworkPreview } from "../../lib/podcastArtworkPreview";

interface PodcastEpisode {
  id: number;
  title: string;
  audio_url: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  published_at?: string | null;
  duration_seconds?: number;
  file_size?: number;
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
  transcript_status?: string;
  chapters?: unknown[];
}

interface EpisodeBatchItem {
  episode?: {
    transcript_status?: string;
  };
  transcript_status?: string;
}

interface ConfirmAction {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  isDanger: boolean;
  onConfirm: () => Promise<void> | void;
}

const PODCAST_ACCESS_COUNT_KEY = "podcast_access_count";

function incrementPodcastAccess(feedId: number): void {
  try {
    const data = localStorage.getItem(PODCAST_ACCESS_COUNT_KEY);
    const counts = data ? JSON.parse(data) : {};
    counts[feedId] = (counts[feedId] || 0) + 1;
    localStorage.setItem(PODCAST_ACCESS_COUNT_KEY, JSON.stringify(counts));
  } catch {
    // Ignore localStorage errors
  }
}

export default function PodcastFeedDetailView() {
  const { feedId: feedIdParam } = useParams<{ feedId: string }>();
  const feedId = Number(feedIdParam);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    currentEpisode,
    playbackErrorEpisodeId,
    isPlaying,
    isLoading,
    playEpisode,
    resumeLoadedEpisode,
    togglePlayPause,
    // Context now handles downloads
    downloadState,
    offlineEpisodes,
    storageInfo,
    startDownload,
    cancelDownload,
    removeDownload,
    finishedEpisodes,
  } = usePodcast();
  const { currentTime, duration } = usePodcastPlaybackProgress();
  const { addToast } = useToast();
  const { formatMessage, formatter, locale, t } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = isDesktopRuntime();
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const localOnlyMode =
    desktopRuntime && desktopRuntimeState?.desktopRuntimeMode === "local-only";
  const runtimeReady = !desktopRuntime || !desktopRuntimeState?.loading;

  const cache = getWebClientCache();
  const queryClient = getWebClientReadQueryClient();
  const cacheScope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getScope(), [cache]),
  );
  const mounted = useRef(true);
  const pageIdentity = JSON.stringify([cacheScope, feedId]);
  const pageEpoch = useRef({ identity: pageIdentity, generation: 0 });
  if (pageEpoch.current.identity !== pageIdentity)
    pageEpoch.current = {
      identity: pageIdentity,
      generation: pageEpoch.current.generation + 1,
    };
  const pendingActions = useRef(new Set<AbortController>());
  const playIntent = useRef(0);
  const [resolvingEpisodeId, setResolvingEpisodeId] = useState<number | null>(
    null,
  );
  const [liveSizes, setLiveSizes] = useState<Record<number, number>>({});
  const [subscribing, setSubscribing] = useState(false);
  const [subscriptionReceipt, setSubscriptionReceipt] = useState<number | null>(
    null,
  );
  const [retryingEpisodeImport, setRetryingEpisodeImport] = useState(false);
  const publisherRefreshFlight = useRef<number | null>(null);
  const [publisherRefreshGeneration, setPublisherRefreshGeneration] = useState<
    number | null
  >(null);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [showTranscriptActionHint, setShowTranscriptActionHint] = useState(
    shouldShowTranscriptLongPressHint,
  );
  const [favoriteEpisodeIds, setFavoriteEpisodeIds] = useState<Set<number>>(
    new Set(),
  );
  const [favoriteLoading, setFavoriteLoading] = useState<
    Record<number, boolean>
  >({});
  const [playlistDialogEpisode, setPlaylistDialogEpisode] =
    useState<PodcastEpisode | null>(null);

  // Pagination
  const PAGE_SIZE = 50;
  const [searchInput, setSearchInput] = useState("");
  const [episodeQuery, setEpisodeQuery] = useState("");
  const [progressFilter, setProgressFilter] =
    useState<EpisodeProgressFilter>("all");

  const feedModel = usePodcastFeedReadModel({
    cache,
    queryClient,
    request: authFetch,
    feedId,
    locale,
    query: episodeQuery,
    progressFilter,
    pageSize: PAGE_SIZE,
    enabled: runtimeReady,
    scopeKey: cacheScope,
  });
  const liveJobs = usePodcastFeedJobs({
    cache,
    queryClient,
    request: authFetch,
    episodeIds: localOnlyMode
      ? []
      : feedModel.data.episodes.map((episode) => episode.id),
  });
  const feed = feedModel.data.feed ?? null;
  const episodeImportStatus = feed?.episode_import_status;
  const episodeImportIncomplete =
    episodeImportStatus === "pending" || episodeImportStatus === "failed";
  const episodes = useMemo<PodcastEpisode[]>(
    () =>
      feedModel.data.episodes.map(
        ({ preview, transcript_available, ...core }) => ({
          ...core,
          ...(preview ?? {}),
          ...(liveSizes[core.id] ? { file_size: liveSizes[core.id] } : {}),
          transcript_status: localOnlyMode
            ? resolveLocalOnlyTranscriptStatus(
                core.id,
                transcript_available ? "completed" : "none",
              )
            : transcript_available
              ? "completed"
              : "none",
        }),
      ),
    [feedModel.data.episodes, liveSizes, localOnlyMode],
  );
  const isSubscribed = feedModel.data.isSubscribed;
  const loading = feedModel.data.isLoading;
  const loadingMore = feedModel.data.isLoadingMore;
  const totalEpisodes = feedModel.data.totalEpisodes;
  const hasEpisodeWindow =
    episodes.length > 0 || feedModel.data.coverage === "complete";
  const offset = episodes.length;
  const readFailure =
    feedModel.data.failure ??
    feedModel.data.stateFailure ??
    liveJobs.data.failure;
  const accessDenied =
    readFailure instanceof CacheReadError &&
    (readFailure.code === "forbidden" || readFailure.code === "not-found");
  const previousAccessDenied = useRef(accessDenied);
  if (previousAccessDenied.current !== accessDenied) {
    previousAccessDenied.current = accessDenied;
    // Business-owner denial does not change the disposable cache admission.
    // Retire actions even if this feed is subsequently admitted again.
    pageEpoch.current.generation++;
  }
  const renderGeneration = pageEpoch.current.generation;
  const { showScopedToast: showTranscriptStatusNotice } = useScopedToast(
    String(renderGeneration),
  );
  const justSubscribed = subscriptionReceipt === renderGeneration;
  const subscriptionConfirmed = justSubscribed || isSubscribed === true;
  const canRefreshPublisher = subscriptionConfirmed && !episodeImportIncomplete;
  const refreshingPublisher = publisherRefreshGeneration === renderGeneration;
  const error = readFailure
    ? t(feed ? "podcast:feed.refreshFailedMessage" : "podcast:errors.feedLoad")
    : null;
  const retryReads = async () => {
    await Promise.all([
      feedModel.actions.retry(),
      ...(liveJobs.data.failure ? [liveJobs.actions.retry()] : []),
    ]);
  };

  // Local progress state to track updates for episodes that are no longer current
  // { [episodeId]: { current_position: number, is_finished: boolean } }
  const [localProgress, setLocalProgress] = useState<
    Record<number, { current_position: number; is_finished: boolean }>
  >({});
  const feedArtworkUrl = feed ? resolveListCoverImageUrl(feed) : undefined;
  const loadingFeedTitle = useMemo(() => {
    const state = location.state as { feedTitle?: unknown } | null;
    const title =
      typeof state?.feedTitle === "string" ? state.feedTitle.trim() : "";
    return title || t("podcast:title");
  }, [locale, location.state, t]);
  const feedDescription = useMemo(
    () => podcastDescriptionText(feed?.description),
    [feed?.description],
  );
  const canExpandFeedDescription = feedDescription.length > 220;

  // Refs to capture latest values for effect cleanup
  const lastTimeRef = useRef(0);
  const lastDurationRef = useRef(0);
  const checkedSizeIdsRef = useRef(new Set()); // Track episodes checked for file size
  const episodeQueryRef = useRef("");
  const autoResumedEpisodeRef = useRef<number | null>(null);
  const episodeCardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pollTranscriptStatusRef = useRef<(episodeId: number) => void>(() => {});

  const capturePageGuard = useCallback(() => {
    const runtimeCurrent = authService.captureRuntimeGuard();
    return () =>
      mounted.current &&
      !accessDenied &&
      runtimeCurrent() &&
      pageEpoch.current.generation === renderGeneration &&
      cacheScope !== null &&
      cache.getScope() === cacheScope;
  }, [cache, cacheScope, renderGeneration, accessDenied]);
  const resolveCurrentEpisode = useCallback(
    async (episode: PodcastEpisode, allowDownloadedAudio: boolean) => {
      const isCurrent = capturePageGuard();
      if (!isCurrent())
        throw Object.assign(new Error("Podcast action cancelled"), {
          name: "AbortError",
        });
      const controller = new AbortController();
      pendingActions.current.add(controller);
      try {
        const result = await resolvePodcastReadAction(episode, {
          allowDownloadedAudio,
          localOnly: localOnlyMode,
          expectedScope: cacheScope,
          signal: controller.signal,
        });
        return { ...result, isCurrent };
      } finally {
        pendingActions.current.delete(controller);
      }
    },
    [capturePageGuard, localOnlyMode, cacheScope],
  );

  useEffect(() => {
    mounted.current = true;
    const controllers = pendingActions.current;
    return () => {
      mounted.current = false;
      controllers.forEach((controller) => controller.abort());
    };
  }, []);
  useEffect(
    () =>
      cache.subscribe((change) => {
        if (change.kind === "scope" || change.kind === "denied") {
          pageEpoch.current.generation++;
          pendingActions.current.forEach((controller) => controller.abort());
          playIntent.current++;
          setConfirmAction(null);
          setPlaylistDialogEpisode(null);
          setResolvingEpisodeId(null);
          setSubscribing(false);
          setRetryingEpisodeImport(false);
        }
      }),
    [cache],
  );

  // Update refs on every render
  lastTimeRef.current = currentTime;
  lastDurationRef.current = duration;

  // Capture progress when switching episodes
  useEffect(() => {
    const prevEp = currentEpisode;
    const isCurrent = capturePageGuard();

    return () => {
      if (prevEp && isCurrent()) {
        // When switching away from an episode, save its final state locally
        // This ensures the UI doesn't revert to the stale DB state until a refresh
        const finalTime = lastTimeRef.current;
        const finalDuration = lastDurationRef.current;
        // If we are very close to the end (within 3s), mark it for immediate UI feedback.
        // Note: We don't have access to 'is_finished' from context directly here without more refs,
        // but time check is usually sufficient for UI feedback.
        const isFinished = finalDuration > 0 && finalTime >= finalDuration - 3;

        setLocalProgress((prev) => ({
          ...prev,
          [prevEp.id]: {
            current_position: finalTime,
            is_finished: isFinished,
          },
        }));
      }
    };
  }, [currentEpisode, capturePageGuard]);

  // Confirmation Dialog State
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );

  // Mobile swipe state
  const [swipedEpisodeId, setSwipedEpisodeId] = useState<
    number | string | null
  >(null);
  const [showSwipeHint] = useState(shouldShowSwipeHint);

  useEffect(() => {
    pendingActions.current.forEach((controller) => controller.abort());
    playIntent.current++;
    autoResumedEpisodeRef.current = null;
    setSearchInput("");
    setEpisodeQuery("");
    setProgressFilter("all");
    setDescriptionExpanded(false);
    setLocalProgress({});
    setLiveSizes({});
    setTranscriptStatus({});
    setRetranscribingEpisodeIds({});
    setConfirmAction(null);
    setPlaylistDialogEpisode(null);
    setFavoriteLoading({});
    setResolvingEpisodeId(null);
    setSubscribing(false);
    setRetryingEpisodeImport(false);
    checkedSizeIdsRef.current.clear();
    if (runtimeReady && cacheScope) {
      void loadFavoriteIds();
      incrementPodcastAccess(feedId);
    }
  }, [feedId, runtimeReady, cacheScope]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    const isCurrent = capturePageGuard();
    void resumePendingPodcastLocalTranscriptionJobs({
      onCompleted: (episodeId) => {
        if (!isCurrent()) return;
        setTranscriptStatus((prev) => ({ ...prev, [episodeId]: "completed" }));
        if (cacheScope)
          void cache.refreshScope(cacheScope, [
            "podcast-catalog",
            "player-core",
          ]);
      },
      onFailed: (episodeId, error) => {
        if (!isCurrent()) return;
        setTranscriptStatus((prev) => ({ ...prev, [episodeId]: "failed" }));
        addToast(
          getErrorMessage(
            error,
            describeMessage("podcast:feed.transcript.completeFailed"),
            "podcast.transcription.complete",
          ),
          "error",
        );
      },
    });
  }, [
    addToast,
    desktopRuntime,
    offlineEpisodes,
    cacheScope,
    feedId,
    cache,
    capturePageGuard,
  ]);

  useEffect(() => {
    episodeQueryRef.current = episodeQuery;
  }, [episodeQuery]);

  const scrollToEpisodeCard = useCallback((episodeId: number) => {
    const card = episodeCardRefs.current.get(episodeId);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  useEffect(() => {
    const resumeEpisodeId = Number(searchParams.get("resume_episode") || 0);
    if (!feed || !resumeEpisodeId || episodes.length === 0) {
      return;
    }
    if (autoResumedEpisodeRef.current === resumeEpisodeId) {
      return;
    }

    const targetEpisode = episodes.find(
      (episode) => episode.id === resumeEpisodeId,
    );

    if (!targetEpisode) {
      if (episodeQueryRef.current.trim()) {
        return;
      }
      if (!feedModel.data.hasNextPage && !feedModel.data.isRefreshing) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete("resume_episode");
        setSearchParams(nextParams, { replace: true });
      } else if (!feedModel.data.failure && !feedModel.data.isRefreshing) {
        void feedModel.actions.loadMore();
      }
      return;
    }

    autoResumedEpisodeRef.current = resumeEpisodeId;
    const resumeSourceType = searchParams.get("source_type");
    const resumeSourceId = searchParams.get("source_id");
    const resumeSourceName = searchParams.get("source_name") || feed.title;
    const resumePlaybackContext =
      resumeSourceType === "playlist" && resumeSourceId
        ? {
            mode: "playlist" as const,
            playlistId: resumeSourceId,
            playlistName: resumeSourceName,
            sourceName: resumeSourceName,
          }
        : resumeSourceType === "channel" && resumeSourceId
          ? {
              mode: "channel" as const,
              feedId: Number(resumeSourceId) || feedId,
              feedTitle: resumeSourceName,
              sourceName: resumeSourceName,
            }
          : resumeSourceType === "single"
            ? {
                mode: "single" as const,
                sourceName: resumeSourceName,
              }
            : {
                mode: "channel" as const,
                feedId,
                feedTitle: feed.title,
                sourceName: feed.title,
              };

    void playResolvedEpisode(targetEpisode, resumePlaybackContext);
    window.setTimeout(() => {
      scrollToEpisodeCard(resumeEpisodeId);
    }, 120);

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("resume_episode");
    nextParams.delete("source_type");
    nextParams.delete("source_id");
    nextParams.delete("source_name");
    setSearchParams(nextParams, { replace: true });
  }, [
    addToast,
    episodes,
    feed,
    feedId,
    offset,
    playEpisode,
    searchParams,
    setSearchParams,
    scrollToEpisodeCard,
    totalEpisodes,
    feedModel.data.hasNextPage,
    feedModel.data.isRefreshing,
    feedModel.data.failure,
    feedModel.actions.loadMore,
  ]);

  // Lazy load file sizes for episodes that miss them (common in some feeds)
  useEffect(() => {
    if (localOnlyMode) return;
    if (!episodes.length) return;

    const missingSizeIds = episodes
      .filter(
        (ep) =>
          (!ep.file_size || ep.file_size === 0) &&
          !checkedSizeIdsRef.current.has(ep.id),
      )
      .map((ep) => ep.id);

    if (missingSizeIds.length > 0) {
      const isCurrent = capturePageGuard();
      const timer = setTimeout(async () => {
        if (!isCurrent()) return;
        missingSizeIds.forEach((id) => checkedSizeIdsRef.current.add(id));
        try {
          const { updated } =
            await podcastApi.checkEpisodeSizes(missingSizeIds);
          if (isCurrent() && Object.keys(updated).length > 0)
            setLiveSizes((prev) => ({ ...prev, ...updated }));
        } catch (error: unknown) {
          reportWebActionFailure(error, {
            operation: "podcast.episode_sizes.load",
            severity: "warning",
          });
        }
      }, 1000); // 1s delay to prioritize initial render

      return () => clearTimeout(timer);
    }
  }, [episodes, localOnlyMode, capturePageGuard]);

  async function loadFeed() {
    return feedModel.actions.refresh();
  }

  async function loadFavoriteIds() {
    const isCurrent = capturePageGuard();
    try {
      const result = await getPodcastFavoriteEpisodeIds();
      if (isCurrent()) setFavoriteEpisodeIds(new Set(result));
    } catch {
      if (isCurrent()) setFavoriteEpisodeIds(new Set());
    }
  }

  async function loadMoreEpisodes() {
    if (feedModel.data.failure) await feedModel.actions.retry();
    else await feedModel.actions.loadMore();
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      const nextQuery = searchInput.trim();
      setEpisodeQuery((prev) => (prev === nextQuery ? prev : nextQuery));
    }, 300);

    return () => clearTimeout(timer);
  }, [searchInput]);

  async function handleSubscribe() {
    if (localOnlyMode) {
      addToast(t("podcast:feed.localAlreadySaved"), "info");
      return;
    }

    const isCurrent = capturePageGuard();
    if (!isCurrent() || subscribing || justSubscribed) return;
    try {
      setSubscribing(true);
      // Persisted previews omit credential-bearing URLs. Only recover the URL
      // over the network when the admitted detail cannot supply it.
      const rssUrl =
        feed?.rss_url ||
        (
          await runWithRequestDeadline(
            (signal) =>
              domainPodcastApi.getFeed(feedId, 1, 0, "", "all", { signal }),
            15_000,
          )
        ).feed.rss_url;
      if (!isCurrent()) return;
      await podcastApi.subscribeToPodcast(rssUrl, {
        id: feed?.id,
        title: feed?.title,
      });
      if (!isCurrent()) return;
      setSubscriptionReceipt(renderGeneration);
      addToast(t("podcast:feed.subscribed"), "success");
      void loadFeed().catch(() => undefined);
    } catch (e: unknown) {
      if (!isCurrent()) return;
      addToast(
        getErrorMessage(
          e,
          describeMessage("podcast:errors.subscribe"),
          "podcast.subscription.add",
        ),
        "error",
      );
    } finally {
      if (isCurrent()) setSubscribing(false);
    }
  }

  async function handleRefreshPublisher() {
    const isCurrent = capturePageGuard();
    if (
      !canRefreshPublisher ||
      !isCurrent() ||
      publisherRefreshFlight.current === renderGeneration
    )
      return;
    publisherRefreshFlight.current = renderGeneration;
    setPublisherRefreshGeneration(renderGeneration);
    const controller = new AbortController();
    pendingActions.current.add(controller);
    let refreshed = false;
    try {
      const result = (await runWithRequestDeadline(
        (signal) => domainPodcastApi.refreshFeed(feedId, { signal }),
        15_000,
        controller.signal,
      )) as { new_episodes: number };
      refreshed = true;
      if (!isCurrent()) return;
      assertReadRefreshSucceeded(await loadFeed());
      if (isCurrent())
        addToast(
          t("podcast:feed.newEpisodesFound", {
            count: result.new_episodes,
            formattedCount: formatter.formatNumber(result.new_episodes),
          }),
          "success",
        );
    } catch (error) {
      if (!isCurrent()) return;
      reportWebActionFailure(error, {
        operation: refreshed
          ? "podcast.feed.reload_after_refresh"
          : "podcast.feed.refresh",
        severity: "warning",
      });
      addToast(
        t(
          refreshed
            ? "podcast:feed.reloadFailedMessage"
            : "podcast:feed.refreshFailedMessage",
        ),
        "warning",
      );
    } finally {
      pendingActions.current.delete(controller);
      if (publisherRefreshFlight.current === renderGeneration) {
        publisherRefreshFlight.current = null;
        if (mounted.current) setPublisherRefreshGeneration(null);
      }
    }
  }

  async function handleRetryEpisodeImport() {
    const isCurrent = capturePageGuard();
    if (!isCurrent() || retryingEpisodeImport) return;
    try {
      setRetryingEpisodeImport(true);
      await runWithRequestDeadline(
        (signal) => domainPodcastApi.retryEpisodeImport(feedId, { signal }),
        15_000,
      );
      if (isCurrent()) assertReadRefreshSucceeded(await loadFeed());
    } catch (error) {
      if (!isCurrent()) return;
      addToast(
        getErrorMessage(
          error,
          describeMessage("podcast:feed.episodeImportFailed"),
          "podcast.feed.episode_import.retry",
        ),
        "error",
      );
    } finally {
      if (isCurrent()) setRetryingEpisodeImport(false);
    }
  }

  const openTranscriptConfirmAction = useCallback(
    (request: TranscriptConfirmRequest) => {
      setConfirmAction({
        isOpen: true,
        title: formatMessage(request.title),
        message: formatMessage(request.message),
        confirmText: formatMessage(request.confirmText),
        isDanger: false,
        onConfirm: async () => {
          try {
            await request.onConfirm();
          } finally {
            setConfirmAction(null);
          }
        },
      });
    },
    [formatMessage],
  );

  const visibleEpisodes = useMemo(
    () =>
      filterPodcastEpisodesForPlaybackQueue({
        episodes,
        currentEpisodeId: currentEpisode?.id,
        currentTime,
        duration,
        localProgress,
        finishedEpisodes,
        progressFilter,
      }),
    [
      currentEpisode?.id,
      currentTime,
      duration,
      episodes,
      finishedEpisodes,
      localProgress,
      progressFilter,
    ],
  );

  const playbackSourceOrder = useMemo<
    podcastApi.PodcastPlaybackSourceOrder | undefined
  >(() => {
    const normalizedQuery = episodeQuery.trim();
    if (progressFilter === "all" && !normalizedQuery) return undefined;

    return {
      ...(progressFilter !== "all" ? { progress_filter: progressFilter } : {}),
      ...(normalizedQuery ? { query: normalizedQuery } : {}),
    };
  }, [episodeQuery, progressFilter]);

  async function playResolvedEpisode(
    episode: PodcastEpisode,
    context: NonNullable<Parameters<typeof playEpisode>[4]>,
  ) {
    const intent = ++playIntent.current;
    const isCurrent = capturePageGuard();
    if (desktopRuntime && isCurrent() && resumeLoadedEpisode(episode.id))
      return;
    setResolvingEpisodeId(episode.id);
    try {
      const resolved = await resolveCurrentEpisode(episode, true);
      if (!resolved.isCurrent() || intent !== playIntent.current || !feed)
        return;
      await playEpisode(
        resolved.episode,
        feed,
        currentEpisode?.id === episode.id
          ? currentTime
          : resolved.startPosition,
        null,
        context,
      );
    } catch (failure) {
      if (isCurrent() && intent === playIntent.current)
        addToast(
          getErrorMessage(
            failure,
            describeMessage("podcast:errors.feedLoad"),
            "podcast.play.resolve",
          ),
          "error",
        );
    } finally {
      if (isCurrent() && intent === playIntent.current)
        setResolvingEpisodeId(null);
    }
  }

  function handlePlayEpisode(episode: PodcastEpisode) {
    if (
      resolvePodcastEpisodePlayAction({
        clickedEpisodeId: episode.id,
        currentEpisodeId: currentEpisode?.id,
        playbackErrorEpisodeId,
      }) === "toggle"
    ) {
      togglePlayPause();
      return;
    }
    if (!feed) return;
    void playResolvedEpisode(episode, {
      mode: "channel",
      feedId,
      feedTitle: feed.title,
      sourceName: feed.title,
      ...(playbackSourceOrder ? { sourceOrder: playbackSourceOrder } : {}),
    });
  }

  async function handleToggleFavorite(episodeId: number) {
    const isCurrent = capturePageGuard();
    const isFavorite = favoriteEpisodeIds.has(episodeId);
    const episode = episodes.find((item) => item.id === episodeId);
    try {
      setFavoriteLoading((prev) => ({ ...prev, [episodeId]: true }));
      if (isFavorite) {
        await removePodcastFavoriteEpisode(episode || episodeId, feed);
        if (!isCurrent()) return;
        setFavoriteEpisodeIds((prev) => {
          const next = new Set(prev);
          next.delete(episodeId);
          return next;
        });
        addToast(t("podcast:favorite.removed"), "info");
      } else {
        await addPodcastFavoriteEpisode(episode || episodeId, feed);
        if (!isCurrent()) return;
        setFavoriteEpisodeIds((prev) => {
          const next = new Set(prev);
          next.add(episodeId);
          return next;
        });
        addToast(t("podcast:favorite.added"), "success");
      }
    } catch (e: unknown) {
      if (!isCurrent()) return;
      addToast(
        getErrorMessage(
          e,
          describeMessage("podcast:errors.favoriteUpdate"),
          "podcast.favorite.update",
        ),
        "error",
      );
    } finally {
      if (isCurrent())
        setFavoriteLoading((prev) => ({ ...prev, [episodeId]: false }));
    }
  }

  // Local transcript progress overrides server snapshots while desktop
  // transcription is running, especially for retranscription of completed items.
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const [retranscribingEpisodeIds, setRetranscribingEpisodeIds] = useState<
    Record<number, boolean>
  >({});
  const resolveEpisodeTranscriptStatus = useCallback(
    (episodeId: number, remoteStatus?: string) =>
      resolveTranscriptVisualState({
        remoteStatus,
        localStatus:
          transcriptStatus[episodeId] ?? liveJobs.data.statuses[episodeId],
        isRetranscribing: retranscribingEpisodeIds[episodeId] === true,
      }),
    [retranscribingEpisodeIds, transcriptStatus, liveJobs.data.statuses],
  );
  const clearRetranscribingEpisode = useCallback((episodeId: number) => {
    setRetranscribingEpisodeIds((prev) => {
      if (!prev[episodeId]) {
        return prev;
      }
      const next = { ...prev };
      delete next[episodeId];
      return next;
    });
  }, []);
  const transcriptHintEpisodeId = useMemo(
    () =>
      episodes.find(
        (episode) =>
          resolveEpisodeTranscriptStatus(
            episode.id,
            episode.transcript_status,
          ) === "completed",
      )?.id ?? null,
    [episodes, resolveEpisodeTranscriptStatus],
  );
  const emptyEpisodeMessage = getEmptyEpisodeMessage(
    episodeQuery,
    progressFilter,
  );
  const dismissTranscriptActionHint = useCallback(() => {
    dismissTranscriptLongPressHint();
    setShowTranscriptActionHint(false);
  }, []);

  const transcriptPreparations = useRef(new Set<string>());
  const [preparingTranscripts, setPreparingTranscripts] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const prepareIntensiveListening = useCallback(
    async (
      episode: PodcastEpisode,
      forceRestart: boolean,
      finishPreparing: () => void,
    ) => {
      const isCurrent = capturePageGuard();
      const chosenArtwork = desktopRuntime
        ? resolvePodcastEpisodeListCover(
            episode,
            feedArtworkUrl,
            feed?.image_url,
          )
        : undefined;
      try {
        const resolved = await resolveCurrentEpisode(episode, false);
        if (!resolved.isCurrent()) return;
        episode = resolved.episode;
      } catch (failure) {
        if (isCurrent())
          addToast(
            getErrorMessage(
              failure,
              describeMessage("podcast:feed.transcript.startFailed"),
              "podcast.transcription.resolve",
            ),
            "error",
          );
        return;
      }
      const status = resolveEpisodeTranscriptStatus(
        episode.id,
        episode.transcript_status,
      );

      if (status === "completed" && !forceRestart) {
        dismissTranscriptActionHint();
        const preview = chosenArtwork
          ? preparePodcastArtworkPreview(episode.id, chosenArtwork)
          : undefined;
        navigate(
          `/player/podcast/${episode.id}`,
          preview === undefined
            ? undefined
            : { state: { podcastArtworkPreview: preview } },
        );
        return;
      }

      if (isTranscriptActiveStatus(status) && !forceRestart) {
        addToast(t("podcast:transcription.inProgressMessage"), "info");
        return;
      }

      if (!desktopRuntime) {
        addToast(t("podcast:feed.transcript.desktopRequired"), "info");
        return;
      }

      let acceptedExecutor: "publisher_url" | "desktop_local" | undefined;
      try {
        const completed = await runDesktopPodcastTranscription({
          episodeId: episode.id,
          force: forceRestart,
          localOnly: localOnlyMode,
          isSurfaceCurrent: isCurrent,
          onAccepted: (executor) => {
            acceptedExecutor = executor;
            if (forceRestart) {
              setRetranscribingEpisodeIds((prev) => ({
                ...prev,
                [episode.id]: true,
              }));
            } else {
              clearRetranscribingEpisode(episode.id);
            }
            setTranscriptStatus((prev) => ({
              ...prev,
              [episode.id]: "pending",
            }));
            finishPreparing();
            if (executor === "desktop_local")
              void cacheDesktopLocalPodcastEpisode(
                { ...episode, transcript_status: "pending" },
                feed,
              );
          },
          needsDownload: !offlineEpisodes.has(episode.id),
          ensureDownloaded: async () => {
            if (!isCurrent()) throw new Error("Podcast action cancelled");
            void cacheDesktopLocalPodcastEpisode(episode, feed);
            await startDownload(episode);
          },
          onStage: (stage) => {
            if (!isCurrent()) return;
            if (stage === "downloading") {
              addToast(
                t(
                  forceRestart
                    ? "podcast:feed.transcript.downloadingAgain"
                    : "podcast:feed.transcript.downloading",
                ),
                "info",
              );
              return;
            }
            if (stage === "transcribing") {
              setTranscriptStatus((prev) => ({
                ...prev,
                [episode.id]: "processing",
              }));
              addToast(
                t(
                  acceptedExecutor === "publisher_url"
                    ? "podcast:transcription.startedNotice"
                    : forceRestart
                      ? "podcast:feed.transcript.regenerating"
                      : "podcast:feed.transcript.generating",
                ),
                "info",
              );
              return;
            }
            addToast(
              t(
                forceRestart
                  ? "podcast:feed.transcript.savingAgain"
                  : "podcast:feed.transcript.saving",
              ),
              "info",
            );
          },
          transcriptionRemoteUrl: settings.transcriptionRemoteUrl,
          activity: {
            episodeTitle: episode.title,
            operation: forceRestart ? "retranscribe" : "transcribe",
            resource: {
              type: "podcast_episode",
              id: String(episode.id),
              title: episode.title,
              sourceId: feed?.id === undefined ? undefined : String(feed.id),
              sourceTitle: feed?.title,
            },
          },
        });

        if (!completed || !isCurrent()) return;
        clearRetranscribingEpisode(episode.id);
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "completed" }));
        void cacheDesktopLocalPodcastEpisode(
          { ...episode, transcript_status: "completed" },
          feed,
        );
        if (cacheScope && acceptedExecutor === "desktop_local")
          void cache.refreshScope(cacheScope, [
            "podcast-catalog",
            "player-core",
          ]);
        addToast(
          t(
            forceRestart
              ? "podcast:feed.transcript.regeneratedToast"
              : "podcast:feed.transcript.readyToast",
          ),
          "success",
        );
      } catch (e: unknown) {
        if (!isCurrent()) return;
        clearRetranscribingEpisode(episode.id);
        if (acceptedExecutor) {
          setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "failed" }));
          if (acceptedExecutor === "desktop_local")
            void cacheDesktopLocalPodcastEpisode(
              { ...episode, transcript_status: "failed" },
              feed,
            );
        }
        addToast(
          getErrorMessage(
            e,
            describeMessage("podcast:feed.transcript.startFailed"),
            "podcast.transcription.start",
          ),
          "error",
        );
      }
    },
    [
      navigate,
      addToast,
      clearRetranscribingEpisode,
      desktopRuntime,
      dismissTranscriptActionHint,
      feed,
      feedArtworkUrl,
      localOnlyMode,
      offlineEpisodes,
      resolveEpisodeTranscriptStatus,
      settings.transcriptionRemoteUrl,
      startDownload,
      cacheScope,
      capturePageGuard,
      resolveCurrentEpisode,
      cache,
      t,
    ],
  );

  const handleIntensiveListening = useCallback(
    async (episode: PodcastEpisode, forceRestart = false) => {
      const isCurrent = capturePageGuard();
      const key = `${renderGeneration}:${episode.id}`;
      const active = transcriptPreparations.current;
      if (!isCurrent() || active.has(key)) return;
      active.add(key);
      setPreparingTranscripts(new Set(active));
      let preparing = true;
      const finish = () => {
        if (!preparing) return;
        preparing = false;
        active.delete(key);
        if (mounted.current) setPreparingTranscripts(new Set(active));
      };
      try {
        await prepareIntensiveListening(episode, forceRestart, finish);
      } finally {
        finish();
      }
    },
    [capturePageGuard, prepareIntensiveListening, renderGeneration],
  );

  // Poll transcript status
  const pollTranscriptStatus = useCallback(
    async (episodeId: number) => {
      const isCurrent = capturePageGuard();
      const poll = async () => {
        if (!isCurrent()) return;
        try {
          const items = localOnlyMode
            ? await getLocalPodcastEpisodesBatch([episodeId])
            : ((await podcastApi.getEpisodesBatch([
                episodeId,
              ])) as EpisodeBatchItem[]);
          if (!isCurrent()) return;
          const item = items?.[0];
          if (!item) return;

          // Note: batch endpoint returns { episode: {...}, feed: {...} }
          const rawStatus =
            item.episode?.transcript_status || item.transcript_status || "none";
          const status = localOnlyMode
            ? resolveLocalOnlyTranscriptStatus(episodeId, rawStatus)
            : rawStatus;
          setTranscriptStatus((prev) => ({ ...prev, [episodeId]: status }));
          if (status !== "pending" && status !== "processing") {
            clearRetranscribingEpisode(episodeId);
          }

          if (status === "completed") {
            if (cacheScope)
              void cache.refreshScope(cacheScope, [
                "podcast-catalog",
                "player-core",
              ]);
            addToast(t("podcast:feed.transcript.readyPollingHint"), "success");
          } else if (status === "failed") {
            addToast(t("podcast:feed.transcript.failedMessage"), "error");
          } else if (status === "pending" || status === "processing") {
            // Continue polling
            setTimeout(poll, 5000);
          }
        } catch (error: unknown) {
          if (!isCurrent()) return;
          reportWebActionFailure(error, {
            operation: "podcast.transcript.status_poll",
            severity: "warning",
          });
          showTranscriptStatusNotice(
            t("podcast:feed.transcript.statusCheckFailed"),
            "warning",
            undefined,
            {
              kind: "retry",
              label: t("common:actions.retry"),
              onClick: () => void poll(),
            },
          );
        }
      };

      poll();
    },
    [
      addToast,
      clearRetranscribingEpisode,
      localOnlyMode,
      cacheScope,
      renderGeneration,
      capturePageGuard,
      resolveCurrentEpisode,
      showTranscriptStatusNotice,
      cache,
      t,
    ],
  );

  pollTranscriptStatusRef.current = pollTranscriptStatus;

  const createTranscriptPressHandlers = useCallback(
    (
      episode: PodcastEpisode,
      status: TranscriptVisualState,
      options?: { closeSwipeRail?: boolean },
    ) => {
      const closeSwipeRail = options?.closeSwipeRail === true;
      const closeInteractions = () => {
        if (closeSwipeRail) {
          setSwipedEpisodeId(null);
        }
      };
      const controller = createTranscriptActionController(status, {
        navigate: () => {
          closeInteractions();
          void handleIntensiveListening(episode);
        },
        showProgress: () => {
          closeInteractions();
          addToast(t("podcast:feed.transcript.progressHint"), "info");
        },
        startTranscription: (forceRestart) => {
          closeInteractions();
          void handleIntensiveListening(episode, forceRestart);
        },
        openConfirm: (request) => {
          closeInteractions();
          openTranscriptConfirmAction(request);
        },
      });
      const pressController = createTranscriptLongPressController({
        onClick: controller.onPrimaryAction,
        onLongPress: controller.onLongPressAction,
      });

      return {
        onClick: (e: MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          pressController.onClick(e);
        },
        onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          pressController.onPointerDown(e);
        },
        onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          pressController.onPointerUp();
        },
        onPointerLeave: (e: PointerEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          pressController.onPointerLeave();
        },
        onPointerCancel: (e: PointerEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          pressController.onPointerCancel();
        },
      };
    },
    [addToast, handleIntensiveListening, openTranscriptConfirmAction],
  );

  // Render intensive listening button
  const renderIntensiveListeningButton = (
    episode: PodcastEpisode,
  ): ReactNode => {
    const status = resolveEpisodeTranscriptStatus(
      episode.id,
      episode.transcript_status,
    );
    const preparing = preparingTranscripts.has(
      `${renderGeneration}:${episode.id}`,
    );
    const desktopButtonClass = getTranscriptDesktopButtonClass(status);
    const pressHandlers = createTranscriptPressHandlers(episode, status);
    const title =
      status === "none"
        ? t("podcast:feed.transcript.generateForIntensive")
        : formatMessage(getTranscriptActionMeta(status).title);

    return (
      <button
        type="button"
        onClick={pressHandlers.onClick}
        onPointerDown={pressHandlers.onPointerDown}
        onPointerUp={pressHandlers.onPointerUp}
        onPointerLeave={pressHandlers.onPointerLeave}
        onPointerCancel={pressHandlers.onPointerCancel}
        disabled={preparing}
        aria-busy={preparing || undefined}
        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} ${desktopButtonClass} disabled:opacity-60`}
        title={title}
      >
        {preparing || shouldRenderTranscriptSpinner(status) ? (
          <Loader2
            aria-hidden="true"
            className={`${PODCAST_EPISODE_ACTION_ICON_CLASS} motion-safe:animate-spin`}
          />
        ) : (
          <BookOpen className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
        )}
      </button>
    );
  };

  const handleDownloadClick = useCallback(
    async (episode: PodcastEpisode) => {
      const episodeId = episode.id;

      // Check if already downloaded
      if (offlineEpisodes.has(episodeId)) {
        const isCurrent = capturePageGuard();
        // Offer to remove
        setConfirmAction({
          isOpen: true,
          title: t("podcast:feed.download.removeTitle"),
          message: t("podcast:feed.download.removeMessage"),
          confirmText: t("podcast:feed.download.removeAction"),
          isDanger: true,
          onConfirm: async () => {
            if (!isCurrent()) return;
            await removeDownload(episodeId, episode.audio_url);
            if (!isCurrent()) return;
            setConfirmAction(null);
            addToast(t("podcast:feed.download.removed"), "info");
          },
        });
        return;
      }

      // Check if currently downloading (handled by render, but safety)
      const state = downloadState[episodeId];
      if (state?.status === "downloading") {
        cancelDownload(episodeId);
        return;
      }

      const isCurrent = capturePageGuard();
      try {
        const resolved = await resolveCurrentEpisode(episode, false);
        if (!resolved.isCurrent()) return;
        void cacheDesktopLocalPodcastEpisode(resolved.episode, feed);
        await startDownload(resolved.episode);
      } catch (failure) {
        if (isCurrent())
          addToast(
            getErrorMessage(
              failure,
              describeMessage("podcast:errors.feedLoad"),
              "podcast.download.resolve",
            ),
            "error",
          );
      }
    },
    [
      feed,
      offlineEpisodes,
      downloadState,
      removeDownload,
      startDownload,
      cancelDownload,
      addToast,
      cacheScope,
      renderGeneration,
      capturePageGuard,
      resolveCurrentEpisode,
      cache,
      t,
    ],
  );

  // Render download button with status
  const renderDownloadButton = (episode: PodcastEpisode): ReactNode => {
    const state = downloadState[episode.id] || { status: "idle", progress: 0 };
    const isOffline = offlineEpisodes.has(episode.id);

    if (state.status === "downloading") {
      return (
        <div className="flex-shrink-0 flex items-center gap-2">
          <div className="relative w-8 h-8 sm:w-10 sm:h-10 group">
            {/* Progress ring */}
            <svg
              className="w-8 h-8 sm:w-10 sm:h-10 -rotate-90"
              viewBox="0 0 40 40"
            >
              <circle
                cx="20"
                cy="20"
                r="16"
                strokeWidth="3"
                stroke="currentColor"
                fill="none"
                className="text-text-muted/40"
              />
              <circle
                cx="20"
                cy="20"
                r="16"
                strokeWidth="3"
                stroke="currentColor"
                fill="none"
                className="text-action-primary-bg"
                strokeDasharray={`${state.progress} 100`}
                strokeLinecap="round"
              />
            </svg>

            {/* Progress Text (shown by default) */}
            <span className="absolute inset-0 flex items-center justify-center text-[10px] font-mono text-action-primary-bg group-hover:opacity-0 transition-opacity">
              {formatter.formatNumber(state.progress / 100, {
                style: "percent",
                maximumFractionDigits: 0,
              })}
            </span>

            {/* Cancel Button (shown on hover) */}
            <button
              onClick={(e: MouseEvent<HTMLButtonElement>) => {
                e.stopPropagation();
                cancelDownload(episode.id);
              }}
              className="absolute inset-0 flex items-center justify-center bg-text-primary/75 rounded-full opacity-0 group-hover:opacity-100 transition-opacity backdrop-blur-sm"
              title={t("podcast:feed.download.cancel")}
            >
              <span className="text-status-error-fg font-bold text-xs">✕</span>
            </button>
          </div>
        </div>
      );
    }

    if (state.status === "error") {
      return (
        <button
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            // Retry download
            handleDownloadClick(episode);
          }}
          className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-status-error-fg hover:border-status-error-fg/30 hover:bg-status-error-fg/10`}
          title={t("podcast:feed.download.failedRetry")}
        >
          <AlertCircle className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
        </button>
      );
    }

    if (isOffline || state.status === "done") {
      return (
        <PodcastDownloadedButton
          onClick={() => void handleDownloadClick(episode)}
        />
      );
    }

    // Default: not downloaded
    return (
      <button
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          handleDownloadClick(episode);
        }}
        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-action-primary-bg/20 hover:bg-action-primary-bg/10 hover:text-action-primary-bg`}
        title={t("podcast:feed.download.offline")}
      >
        <Download className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
      </button>
    );
  };

  useDetailedActivitySource({
    ownerId: "web:podcast-feed",
    domain: "podcast",
    activity: "browsing",
    title: feed?.title || loadingFeedTitle,
    resource: {
      type: "podcast_feed",
      id: String(feedIdParam || feedId),
      title: feed?.title || loadingFeedTitle,
    },
    data: {
      view: "feed",
      loading,
      error: Boolean(error),
      subscribed: isSubscribed,
      query: episodeQuery.trim() || undefined,
      progressFilter,
      visibleEpisodeCount: visibleEpisodes.length,
      loadedEpisodeCount: episodes.length,
      totalEpisodeCount: totalEpisodes,
      visibleEpisodes: visibleEpisodes.slice(0, 12).map((episode) => ({
        id: episode.id,
        title: episode.title,
        positionSec: episode.position_seconds,
        durationSec: episode.duration_seconds,
        progressPercent: episode.progress_percent,
        finished: episode.is_finished,
        favorite: favoriteEpisodeIds.has(episode.id),
        transcriptStatus: episode.transcript_status,
      })),
      currentEpisode:
        currentEpisode &&
        episodes.some((episode) => episode.id === currentEpisode.id)
          ? {
              id: currentEpisode.id,
              title: currentEpisode.title,
              playing: isPlaying,
            }
          : undefined,
      selectedEpisode: playlistDialogEpisode
        ? { id: playlistDialogEpisode.id, title: playlistDialogEpisode.title }
        : undefined,
    },
  });

  if (loading && !feed) {
    return (
      <div className="flex h-safe-viewport flex-col items-center justify-center gap-3 bg-surface-canvas text-text-muted">
        <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
        <p className="px-6 text-center text-xs font-mono uppercase tracking-widest">
          {t("podcast:feed.loadingNamed", { title: loadingFeedTitle })}
        </p>
      </div>
    );
  }

  if (!feed) {
    return (
      <div className="flex h-safe-viewport items-center justify-center bg-surface-canvas px-6">
        <div className="max-w-md space-y-4 text-center">
          <div>
            <h1 className="text-lg font-semibold text-text-primary">
              {t("podcast:feed.unavailableTitle")}
            </h1>
            <p className="mt-2 text-sm text-text-secondary">
              {error || t("podcast:feed.missingMessage")}
            </p>
          </div>
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={() => void retryReads()}
              className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              {t("common:actions.retry")}
            </button>
            <Link
              to="/podcast"
              className="inline-flex items-center gap-2 rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-primary"
            >
              <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
              {t("podcast:tabs.listen")}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const showSubscribeAction =
    subscriptionConfirmed || (!localOnlyMode && isSubscribed === false);
  const subscribeLabel = t(
    subscriptionConfirmed
      ? "podcast:actions.subscribedTo"
      : "podcast:actions.subscribeTo",
    { title: feed.title },
  );

  return (
    <div className="relative h-safe-viewport overflow-y-auto overscroll-y-contain bg-surface-canvas pb-32 font-sans text-text-primary">
      <PodcastBackgroundAmbience />

      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-border-default bg-surface-canvas/90 backdrop-blur-xl">
        <div className="max-w-5xl mx-auto px-6 py-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => {
                if (window.history.length > 1) {
                  navigate(-1);
                } else {
                  navigate("/podcast");
                }
              }}
              className="w-10 h-10 rounded-full flex items-center justify-center bg-surface-card border border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover transition-all group"
              aria-label={t("podcast:feed.back")}
            >
              <BackArrowIcon className="w-5 h-5 transition-transform ltr:group-hover:-translate-x-0.5 rtl:group-hover:translate-x-0.5" />
            </button>

            <div className="flex items-center gap-3 flex-1 min-w-0">
              <div className="p-1.5 rounded bg-action-primary-bg/10 border border-action-primary-bg/20">
                <Rss className="w-4 h-4 text-action-primary-bg flex-shrink-0" />
              </div>
              <span className="text-sm font-mono text-text-secondary truncate uppercase tracking-wider">
                {feed.title}
              </span>
            </div>

            {canRefreshPublisher && (
              <button
                type="button"
                onClick={() => void handleRefreshPublisher()}
                disabled={refreshingPublisher}
                aria-busy={refreshingPublisher || undefined}
                aria-label={t("podcast:feed.refresh")}
                title={t("podcast:feed.refresh")}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface-card text-text-secondary enabled:hover:bg-surface-raisedHover disabled:opacity-60"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`h-4 w-4 ${refreshingPublisher ? "motion-safe:animate-spin" : ""}`}
                />
              </button>
            )}

            {/* Storage indicator */}
            {storageInfo && (
              <div className="hidden sm:flex items-center gap-2 text-[10px] text-text-muted font-mono border border-border px-2 py-1 rounded bg-surface-raised/70">
                <HardDrive className="w-3 h-3" />
                <span>
                  {formatter.formatFileSize(storageInfo.used)} /{" "}
                  {formatter.formatFileSize(storageInfo.quota)}
                </span>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-5 space-y-5 sm:px-6 sm:py-6 relative z-10">
        {/* Feed info card */}
        <div
          className="group relative flex items-start gap-4 overflow-hidden rounded-2xl border border-border bg-surface-canvas/40 p-4 sm:gap-5 sm:p-5"
          data-testid="podcast-feed-info-card"
        >
          <div className="absolute inset-0 bg-gradient-to-r from-action-primary-bg/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-1000 pointer-events-none" />

          {showSubscribeAction && (
            <button
              type="button"
              onClick={handleSubscribe}
              disabled={subscribing || subscriptionConfirmed}
              aria-label={subscribeLabel}
              title={subscribeLabel}
              aria-busy={subscribing || undefined}
              className="absolute end-3 top-3 z-20 flex h-9 w-9 items-center justify-center rounded-full border border-border-default bg-surface-raised text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              {subscribing ? (
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              ) : subscriptionConfirmed ? (
                <Check aria-hidden="true" className="h-4 w-4" />
              ) : (
                <Plus aria-hidden="true" className="h-4 w-4" />
              )}
            </button>
          )}

          {feedArtworkUrl ? (
            <div className="relative group/image flex-shrink-0">
              <div className="absolute inset-0 bg-action-primary-bg/20 blur-xl opacity-0 group-hover/image:opacity-50 transition-opacity duration-500 rounded-full" />
              <CachedImage
                src={feedArtworkUrl}
                alt={feed.title}
                referrerPolicy="no-referrer"
                className="w-20 h-20 sm:w-28 sm:h-28 rounded-xl sm:rounded-2xl object-cover border border-border shadow-xl relative z-10"
              />
            </div>
          ) : (
            <div className="w-20 h-20 sm:w-28 sm:h-28 rounded-xl sm:rounded-2xl bg-gradient-to-br from-surface-raised to-surface-card flex items-center justify-center flex-shrink-0 border border-border relative z-10">
              <Headphones className="w-8 h-8 sm:w-10 sm:h-10 text-text-muted" />
            </div>
          )}

          <div
            className={`flex-1 min-w-0 space-y-3 relative z-10 ${showSubscribeAction ? "pe-10 sm:pe-12" : ""}`}
          >
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold font-serif text-text-primary tracking-tight leading-tight">
                {feed.title}
              </h1>
              {feed.author && (
                <p className="text-text-secondary mt-1.5 font-mono text-xs uppercase tracking-wider">
                  {feed.author}
                </p>
              )}
            </div>

            {localOnlyMode ? (
              <span className="inline-flex items-center gap-1.5 rounded border border-border bg-surface-raised px-2 py-1 font-mono text-xs text-text-secondary">
                <HardDrive className="w-3 h-3" />
                {t("podcast:labels.localFeed")}
              </span>
            ) : null}

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
                {feed.website_url && (
                  <a
                    href={feed.website_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="col-span-2 inline-flex w-full items-center justify-center gap-2 px-3 py-2 text-xs font-bold uppercase tracking-wider bg-surface-card text-text-primary rounded-xl hover:bg-surface-raisedHover transition-colors border border-border sm:col-auto sm:w-auto"
                  >
                    <ExternalLink className="w-3 h-3" />
                    {t("podcast:feed.website")}
                  </a>
                )}
              </div>

              {feedDescription && (
                <div className="space-y-1.5">
                  <div
                    className={`${
                      canExpandFeedDescription && descriptionExpanded
                        ? "max-h-48 overflow-y-auto overscroll-contain pe-1 sm:max-h-56 "
                        : ""
                    }`}
                  >
                    <p
                      className={`${
                        canExpandFeedDescription && !descriptionExpanded
                          ? "line-clamp-3 "
                          : ""
                      }text-sm leading-relaxed text-text-secondary font-serif`}
                    >
                      {feedDescription}
                    </p>
                  </div>
                  {canExpandFeedDescription && (
                    <button
                      type="button"
                      onClick={() => setDescriptionExpanded((prev) => !prev)}
                      className="text-xs font-bold uppercase tracking-wider text-action-primary-bg hover:text-action-primary-bg/80"
                    >
                      {t(
                        descriptionExpanded
                          ? "podcast:feed.showLess"
                          : "podcast:feed.showMore",
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Episodes list */}
        <div className="space-y-6">
          <div className="flex items-center justify-between gap-4 border-b border-border/60 pb-4">
            <h2 className="text-xl font-bold font-serif text-text-primary flex items-center gap-3">
              <span className="w-1.5 h-6 bg-action-primary-bg rounded-full" />
              {t("podcast:feed.episodesTitle")}
            </h2>
          </div>

          <div className="relative">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
            <input
              type="search"
              maxLength={256}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t("podcast:feed.searchPlaceholder")}
              className="w-full rounded-xl border border-border bg-surface-canvas/40 py-2.5 ps-10 pe-3 text-sm text-text-primary placeholder:text-text-muted focus:border-action-primary-bg/50 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ["all", "podcast:feed.filters.all"],
                ["unfinished", "podcast:feed.filters.unfinished"],
                ["finished", "podcast:feed.filters.finished"],
              ] as const
            ).map(([value, label]) => {
              const isActive = progressFilter === value;
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setSwipedEpisodeId(null);
                    setProgressFilter(value);
                  }}
                  className={`rounded-full border px-3 py-1.5 text-xs font-mono uppercase tracking-wider transition-colors ${
                    isActive
                      ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
                      : "border-border bg-surface-canvas/40 text-text-muted hover:border-border-hover hover:bg-surface-raisedHover/60 hover:text-text-primary"
                  }`}
                >
                  {t(label)}
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            {episodeImportIncomplete && (
              <div className="flex flex-wrap items-center justify-center gap-3 rounded-2xl border border-border/60 bg-surface-card/90 p-8 text-sm text-text-secondary">
                <p role="status">
                  {t(
                    episodeImportStatus === "pending"
                      ? "podcast:feed.episodeImportPending"
                      : "podcast:feed.episodeImportFailed",
                  )}
                </p>
                {episodeImportStatus === "failed" &&
                  (isSubscribed || justSubscribed) && (
                    <button
                      type="button"
                      disabled={retryingEpisodeImport}
                      aria-busy={retryingEpisodeImport || undefined}
                      onClick={() => void handleRetryEpisodeImport()}
                      className="font-semibold text-action-primary-bg disabled:opacity-50"
                    >
                      {t("common:actions.retry")}
                    </button>
                  )}
              </div>
            )}
            {!episodeImportIncomplete &&
              !hasEpisodeWindow &&
              !error &&
              (loading || feedModel.data.isRefreshing ? (
                <div
                  role="status"
                  aria-label={t("common:status.loading")}
                  className="flex justify-center p-8"
                >
                  <Loader2
                    className="h-6 w-6 animate-spin text-text-muted"
                    aria-hidden="true"
                  />
                </div>
              ) : (
                <div className="space-y-3 p-8 text-center text-text-secondary">
                  <p>{t("podcast:errors.feedLoad")}</p>
                  <button
                    type="button"
                    onClick={() => void retryReads()}
                    className="text-action-primary-bg"
                  >
                    {t("common:actions.retry")}
                  </button>
                </div>
              ))}
            {!episodeImportIncomplete &&
              visibleEpisodes.length === 0 &&
              hasEpisodeWindow && (
                <div className="bg-surface-card/90 border border-border/60 rounded-2xl p-8 text-center text-text-secondary text-sm">
                  {formatMessage(emptyEpisodeMessage)}
                </div>
              )}

            {visibleEpisodes.map((episode) => {
              const isCurrentEpisode = currentEpisode?.id === episode.id;
              const isOffline = offlineEpisodes.has(episode.id);
              const { position, progressPercent, isFinished } =
                resolveEpisodeProgressSnapshot({
                  episode,
                  isCurrentEpisode,
                  currentTime,
                  duration,
                  localState: localProgress[episode.id],
                  finishedEpisodes,
                });

              const dState = downloadState[episode.id];
              const isDownloading = dState?.status === "downloading";
              const isError = dState?.status === "error";
              const terminalDownloadMessage =
                getTerminalDownloadMessage(dState);
              const episodeTranscriptStatus = resolveEpisodeTranscriptStatus(
                episode.id,
                episode.transcript_status,
              );
              const preparingTranscript = preparingTranscripts.has(
                `${renderGeneration}:${episode.id}`,
              );
              const transcriptActionMeta = getTranscriptActionMeta(
                episodeTranscriptStatus,
              );
              const transcriptActionIconKind = getTranscriptActionIconKind(
                episodeTranscriptStatus,
              );
              const mobileTranscriptPressHandlers =
                createTranscriptPressHandlers(
                  episode,
                  episodeTranscriptStatus,
                  { closeSwipeRail: true },
                );

              const mobileActions: SwipeAction[] = [
                {
                  icon: (
                    <Heart
                      className="w-4 h-4"
                      fill={
                        favoriteEpisodeIds.has(episode.id)
                          ? "currentColor"
                          : "none"
                      }
                    />
                  ),
                  onClick: () => void handleToggleFavorite(episode.id),
                  disabled: favoriteLoading[episode.id],
                  className: `${
                    favoriteEpisodeIds.has(episode.id)
                      ? "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25"
                      : "text-text-secondary bg-surface-raised border-border"
                  } border`,
                  title: t(
                    favoriteEpisodeIds.has(episode.id)
                      ? "podcast:actions.removeFromFavorites"
                      : "podcast:actions.addToFavorites",
                  ),
                },
                {
                  icon: <ListPlus className="w-4 h-4" />,
                  onClick: () => setPlaylistDialogEpisode(episode),
                  className:
                    "text-text-secondary bg-surface-raised border-border border",
                  title: t("podcast:actions.addEpisodeToPlaylist"),
                },
                {
                  icon:
                    preparingTranscript ||
                    transcriptActionIconKind === "loader" ? (
                      <Loader2
                        aria-hidden="true"
                        className="w-4 h-4 motion-safe:animate-spin"
                      />
                    ) : (
                      <BookOpen className="w-4 h-4" />
                    ),
                  onClick: mobileTranscriptPressHandlers.onClick,
                  onPointerDown: mobileTranscriptPressHandlers.onPointerDown,
                  onPointerUp: mobileTranscriptPressHandlers.onPointerUp,
                  onPointerLeave: mobileTranscriptPressHandlers.onPointerLeave,
                  onPointerCancel:
                    mobileTranscriptPressHandlers.onPointerCancel,
                  disabled: isDownloading || preparingTranscript,
                  busy: preparingTranscript,
                  className: `${
                    isDownloading || preparingTranscript
                      ? "text-text-muted/50 bg-surface-raised border-border/70"
                      : transcriptActionMeta.className
                  } border`,
                  title:
                    episodeTranscriptStatus === "none"
                      ? t("podcast:feed.transcript.generate")
                      : formatMessage(transcriptActionMeta.title),
                },
                {
                  icon: isDownloading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : isOffline ? (
                    <CheckCheck className="h-[19px] w-[19px]" />
                  ) : (
                    <Download className="w-4 h-4" />
                  ),
                  onClick: () => handleDownloadClick(episode),
                  show: terminalDownloadMessage === null,
                  disabled: isDownloading,
                  className: `${
                    isError
                      ? "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25"
                      : isOffline
                        ? "text-status-success-fg bg-status-success-fg/10 border-status-success-fg/25"
                        : isDownloading
                          ? "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25"
                          : "text-text-muted bg-surface-raised border-border"
                  } border`,
                  title: t(
                    isOffline
                      ? "podcast:feed.download.downloadedRemove"
                      : isDownloading
                        ? "podcast:feed.download.downloading"
                        : isError
                          ? "podcast:feed.download.failedRetry"
                          : "podcast:feed.download.offline",
                  ),
                },
              ];

              return (
                <PodcastEpisodeListItem
                  key={episode.id}
                  episode={episode}
                  feedImageUrl={feedArtworkUrl}
                  feedImageSourceUrl={feed.image_url}
                  itemRef={(node) => {
                    if (node) {
                      episodeCardRefs.current.set(episode.id, node);
                    } else {
                      episodeCardRefs.current.delete(episode.id);
                    }
                  }}
                  isCurrentEpisode={isCurrentEpisode}
                  isPlaying={isPlaying}
                  isLoading={isLoading}
                  isResolving={resolvingEpisodeId === episode.id}
                  isFinished={isFinished}
                  isOffline={isOffline}
                  position={position}
                  progressPercent={progressPercent}
                  isDownloading={isDownloading}
                  isDownloadError={isError}
                  isFavorite={favoriteEpisodeIds.has(episode.id)}
                  isFavoriteLoading={favoriteLoading[episode.id]}
                  mobileActions={mobileActions}
                  swipedEpisodeId={swipedEpisodeId}
                  onSwipedEpisodeChange={setSwipedEpisodeId}
                  showSwipeHint={showSwipeHint}
                  showTranscriptActionHint={
                    showTranscriptActionHint &&
                    transcriptHintEpisodeId === episode.id &&
                    episodeTranscriptStatus === "completed"
                  }
                  onPlay={() => handlePlayEpisode(episode)}
                  onToggleFavorite={() => void handleToggleFavorite(episode.id)}
                  onOpenPlaylist={() => setPlaylistDialogEpisode(episode)}
                  intensiveListeningButton={renderIntensiveListeningButton(
                    episode,
                  )}
                  downloadFailureMessage={
                    terminalDownloadMessage
                      ? t(terminalDownloadMessage)
                      : undefined
                  }
                  downloadButton={
                    terminalDownloadMessage
                      ? null
                      : renderDownloadButton(episode)
                  }
                />
              );
            })}
          </div>

          {/* Load More Button */}
          {feedModel.data.hasNextPage && (
            <div className="flex justify-center pt-8">
              <button
                onClick={loadMoreEpisodes}
                disabled={loadingMore}
                className="px-8 py-3 bg-surface-card hover:bg-surface-raisedHover border border-border rounded-xl text-text-primary font-mono text-xs uppercase tracking-widest transition-colors flex items-center gap-3"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t("podcast:feed.loadingMore")}
                  </>
                ) : (
                  <>
                    <span>
                      {t(
                        feedModel.data.isLoadMoreError
                          ? "common:actions.retry"
                          : "podcast:feed.loadMore",
                      )}
                    </span>
                    <span className="text-text-muted">
                      ({formatter.formatNumber(Math.min(offset, totalEpisodes))}{" "}
                      / {formatter.formatNumber(totalEpisodes)})
                    </span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </main>

      {/* Confirmation Dialog */}
      <Dialog
        isOpen={Boolean(confirmAction?.isOpen)}
        onClose={() => setConfirmAction(null)}
        title={confirmAction?.title}
        footer={
          <>
            <DialogButton
              variant="ghost"
              onClick={() => setConfirmAction(null)}
            >
              {t("common:actions.cancel")}
            </DialogButton>
            <DialogButton
              variant={confirmAction?.isDanger ? "danger" : "primary"}
              onClick={confirmAction?.onConfirm}
            >
              {confirmAction?.confirmText || t("common:actions.confirm")}
            </DialogButton>
          </>
        }
      >
        <p>{confirmAction?.message}</p>
      </Dialog>

      <PlaylistPickerDialog
        isOpen={playlistDialogEpisode !== null}
        onClose={() => setPlaylistDialogEpisode(null)}
        episodeId={playlistDialogEpisode?.id ?? null}
        episodeTitle={playlistDialogEpisode?.title}
        episode={playlistDialogEpisode}
        feed={feed}
      />
    </div>
  );
}
