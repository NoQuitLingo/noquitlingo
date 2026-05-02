/**
 * Podcast Feed Detail View - Shows episodes with play buttons.
 * Enhanced with offline download support and progress tracking.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  RefreshCw,
  Trash2,
  Loader2,
  Clock,
  Headphones,
  Rss,
  ExternalLink,
  Download,
  CheckCircle2,
  MinusCircle,
  AlertCircle,
  CloudOff,
  HardDrive,
  Info,
  Plus,
  BookOpen,
  Heart,
  ListPlus,
  Search,
} from "lucide-react";
import * as podcastApi from "../../api/podcast";
import { usePodcast } from "../../context/PodcastContext";
import { useGlobalState } from "../../context/GlobalContext";
import { useToast, Dialog, DialogButton } from "../../components/ui";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import PlaylistPickerDialog from "../../components/podcast/PlaylistPickerDialog";
import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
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
  getTranscriptBadgeMeta,
  getTranscriptStatusIconKind,
  isTranscriptActiveStatus,
  resolveTranscriptVisualState,
  shouldRenderTranscriptSpinner,
  type TranscriptVisualState,
} from "../../components/podcast/transcriptStatus";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { runPodcastLocalTranscriptionFlow } from "./runPodcastLocalTranscriptionFlow";
import {
  createTranscriptActionController,
  type TranscriptConfirmRequest,
} from "./transcriptActionBehavior";
import {
  matchesEpisodeProgressFilter,
  resolveEpisodeProgressSnapshot,
  type EpisodeProgressFilter,
} from "./podcastFeedProgressFilter";
import { resolvePodcastEpisodePlayAction } from "./podcastPlaybackAction";

interface PodcastFeed {
  id: number;
  title: string;
  rss_url: string;
  image_url?: string | null;
  author?: string | null;
  website_url?: string | null;
  description?: string | null;
}

interface PodcastEpisode {
  id: number;
  title: string;
  audio_url: string;
  image_url?: string | null;
  published_at?: string | null;
  duration_seconds?: number;
  file_size?: number;
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
  transcript_status?: string;
  chapters?: unknown[];
}

interface FeedDetailResponse {
  feed: PodcastFeed;
  episodes: PodcastEpisode[];
  is_subscribed: boolean;
  total_episodes?: number;
}

interface EpisodeBatchItem {
  episode?: {
    transcript_status?: string;
  };
  transcript_status?: string;
}

interface DownloadItemState {
  status: "idle" | "downloading" | "done" | "error";
  progress: number;
  error?: string;
}

interface ConfirmAction {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  isDanger: boolean;
  onConfirm: () => Promise<void> | void;
}

interface PodcastContextValue {
  currentEpisode: PodcastEpisode | null;
  playbackErrorEpisodeId: number | null;
  isPlaying: boolean;
  isLoading: boolean;
  currentTime: number;
  duration: number;
  playEpisode: (
    episode: PodcastEpisode,
    feed: PodcastFeed,
    start: number | null,
  ) => void;
  togglePlayPause: () => void;
  downloadState: Record<number, DownloadItemState>;
  offlineEpisodes: Set<number>;
  storageInfo: { usedMB: number; quotaMB: number } | null;
  startDownload: (episode: PodcastEpisode) => void;
  cancelDownload: (episodeId: number) => void;
  removeDownload: (episodeId: number, audioUrl: string) => Promise<unknown>;
  finishedEpisodes: Set<number>;
}

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  return "Unknown error";
};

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

function formatDuration(seconds: number | null | undefined) {
  if (!seconds) return "";
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${mins} min`;
}

function formatDate(dateStr: string | null | undefined) {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatFileSize(bytes: number | null | undefined) {
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${bytes.toFixed(1)} ${units[i]}`;
}

export default function PodcastFeedDetailView() {
  const { feedId: feedIdParam } = useParams<{ feedId: string }>();
  const feedId = Number(feedIdParam);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    currentEpisode,
    playbackErrorEpisodeId,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    playEpisode,
    togglePlayPause,
    // Context now handles downloads
    downloadState,
    offlineEpisodes,
    storageInfo,
    startDownload,
    cancelDownload,
    removeDownload,
    finishedEpisodes,
  } = usePodcast() as PodcastContextValue;
  const { addToast } = useToast();
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = isDesktopRuntime();

  const [feed, setFeed] = useState<PodcastFeed | null>(null);
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([]);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefreshing, setAutoRefreshing] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [showTranscriptActionHint, setShowTranscriptActionHint] = useState(
    shouldShowTranscriptLongPressHint,
  );
  const [error, setError] = useState<string | null>(null);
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
  const [offset, setOffset] = useState(0);
  const [totalEpisodes, setTotalEpisodes] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [episodeQuery, setEpisodeQuery] = useState("");
  const [progressFilter, setProgressFilter] =
    useState<EpisodeProgressFilter>("all");

  // Auto-refresh state
  const hasAutoRefreshedRef = useRef(false);

  // Local progress state to track updates for episodes that are no longer current
  // { [episodeId]: { current_position: number, is_finished: boolean } }
  const [localProgress, setLocalProgress] = useState<
    Record<number, { current_position: number; is_finished: boolean }>
  >({});

  // Refs to capture latest values for effect cleanup
  const lastTimeRef = useRef(0);
  const lastDurationRef = useRef(0);
  const checkedSizeIdsRef = useRef(new Set()); // Track episodes checked for file size
  const episodeQueryRef = useRef("");
  const autoResumedEpisodeRef = useRef<number | null>(null);
  const resumeResolveInFlightRef = useRef<number | null>(null);
  const episodeCardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const loadFeedRef = useRef<
    (
      reset?: boolean,
      query?: string,
      progressFilterOverride?: EpisodeProgressFilter,
    ) => Promise<void>
  >(async () => {});
  const handleRefreshRef = useRef<(silent?: boolean) => Promise<void>>(
    async () => {},
  );
  const pollTranscriptStatusRef = useRef<(episodeId: number) => void>(() => {});
  const didInitProgressFilterRef = useRef(false);

  // Update refs on every render
  lastTimeRef.current = currentTime;
  lastDurationRef.current = duration;

  // Capture progress when switching episodes
  useEffect(() => {
    const prevEp = currentEpisode;

    return () => {
      if (prevEp) {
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
  }, [currentEpisode]);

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
    setSearchInput("");
    setEpisodeQuery("");
    void loadFeedRef.current(true, "", progressFilter);
    void loadFavoriteIds();
    checkedSizeIdsRef.current.clear();
    hasAutoRefreshedRef.current = false; // Reset for new feed
  }, [feedId]);

  useEffect(() => {
    if (!feedId) return;
    void loadFeedRef.current(false, episodeQuery, progressFilter);
  }, [episodeQuery, feedId]);

  useEffect(() => {
    if (!didInitProgressFilterRef.current) {
      didInitProgressFilterRef.current = true;
      return;
    }
    if (!feedId) return;
    void loadFeedRef.current(true, episodeQuery, progressFilter);
  }, [progressFilter]);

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
      if (resumeResolveInFlightRef.current === resumeEpisodeId) {
        return;
      }
      if (offset >= totalEpisodes) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete("resume_episode");
        setSearchParams(nextParams, { replace: true });
        return;
      }

      resumeResolveInFlightRef.current = resumeEpisodeId;
      void (async () => {
        try {
          let cursor = offset;
          let mergedEpisodes = episodes;

          while (cursor < totalEpisodes) {
            const result = (await podcastApi.getFeedDetail(
              feedId,
              PAGE_SIZE,
              cursor,
              "",
              progressFilter,
            )) as FeedDetailResponse;
            if (!result.episodes || result.episodes.length === 0) {
              break;
            }

            mergedEpisodes = [...mergedEpisodes, ...result.episodes];
            cursor += result.episodes.length;

            setEpisodes(mergedEpisodes);
            setOffset(cursor);
            setTotalEpisodes(result.total_episodes || cursor);

            const found = mergedEpisodes.some(
              (episode) => episode.id === resumeEpisodeId,
            );
            if (found) {
              break;
            }
          }
        } catch (e: unknown) {
          console.error("Failed to locate resume episode in feed", e);
        } finally {
          resumeResolveInFlightRef.current = null;
        }
      })();
      return;
    }

    autoResumedEpisodeRef.current = resumeEpisodeId;
    playEpisode(targetEpisode, feed, null);
    window.setTimeout(() => {
      scrollToEpisodeCard(resumeEpisodeId);
    }, 120);

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("resume_episode");
    setSearchParams(nextParams, { replace: true });
  }, [
    episodes,
    feed,
    feedId,
    offset,
    playEpisode,
    searchParams,
    setSearchParams,
    scrollToEpisodeCard,
    totalEpisodes,
  ]);

  // Auto-refresh logic: trigger refresh once when subscribed feed is loaded (silent)
  useEffect(() => {
    if (!loading && isSubscribed && !hasAutoRefreshedRef.current) {
      hasAutoRefreshedRef.current = true;
      void handleRefreshRef.current(true); // Silent refresh
    }
  }, [loading, isSubscribed, feedId]);

  // Lazy load file sizes for episodes that miss them (common in some feeds)
  useEffect(() => {
    if (!episodes.length) return;

    const missingSizeIds = episodes
      .filter(
        (ep) =>
          (!ep.file_size || ep.file_size === 0) &&
          !checkedSizeIdsRef.current.has(ep.id),
      )
      .map((ep) => ep.id);

    if (missingSizeIds.length > 0) {
      // Mark as checked to prevent infinite loops/duplicate calls
      missingSizeIds.forEach((id) => checkedSizeIdsRef.current.add(id));

      const timer = setTimeout(async () => {
        try {
          const { updated } =
            await podcastApi.checkEpisodeSizes(missingSizeIds);
          if (Object.keys(updated).length > 0) {
            setEpisodes((prev) =>
              prev.map((ep) =>
                updated[ep.id] ? { ...ep, file_size: updated[ep.id] } : ep,
              ),
            );
          }
        } catch (e: unknown) {
          console.error("Failed to check file sizes", e);
        }
      }, 1000); // 1s delay to prioritize initial render

      return () => clearTimeout(timer);
    }
  }, [episodes]);

  async function loadFeed(
    reset = false,
    query = episodeQueryRef.current,
    progressFilterOverride: EpisodeProgressFilter = progressFilter,
  ) {
    try {
      if (reset) {
        window.scrollTo(0, 0);
        setLoading(true);
        setOffset(0);
        setEpisodes([]);
      }

      const result = (await podcastApi.getFeedDetail(
        feedId,
        PAGE_SIZE,
        0,
        query,
        progressFilterOverride,
      )) as FeedDetailResponse;

      setFeed(result.feed);
      setEpisodes(result.episodes);
      setIsSubscribed(result.is_subscribed);
      setTotalEpisodes(result.total_episodes || result.episodes.length); // Fallback
      setOffset(result.episodes.length); // Prepare next offset

      // Record access count for sorting in library
      incrementPodcastAccess(Number(feedId));
    } catch (e: unknown) {
      setError(getErrorMessage(e));
    } finally {
      if (reset) setLoading(false);
    }
  }

  loadFeedRef.current = loadFeed;

  async function loadFavoriteIds() {
    try {
      const result = (await podcastApi.getFavoriteEpisodeIds()) as {
        episode_ids?: number[];
      };
      setFavoriteEpisodeIds(new Set(result.episode_ids || []));
    } catch {
      setFavoriteEpisodeIds(new Set());
    }
  }

  async function loadMoreEpisodes() {
    if (loadingMore || offset >= totalEpisodes) return;

    try {
      setLoadingMore(true);
      const result = (await podcastApi.getFeedDetail(
        feedId,
        PAGE_SIZE,
        offset,
        episodeQuery,
        progressFilter,
      )) as FeedDetailResponse;

      setEpisodes((prev) => [...prev, ...result.episodes]);
      setOffset((prev) => prev + result.episodes.length);
      // Optionally update total in case it changed
      if (result.total_episodes) setTotalEpisodes(result.total_episodes);
    } catch (e: unknown) {
      addToast("Failed to load more episodes: " + getErrorMessage(e), "error");
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      const nextQuery = searchInput.trim();
      setEpisodeQuery((prev) => (prev === nextQuery ? prev : nextQuery));
    }, 300);

    return () => clearTimeout(timer);
  }, [searchInput]);

  async function handleRefresh(silent = false) {
    try {
      if (silent) {
        setAutoRefreshing(true);
      } else {
        setRefreshing(true);
      }
      const result = await podcastApi.refreshFeed(feedId);
      if (result.new_episodes > 0) {
        const activeQuery = episodeQueryRef.current;
        // Only reload if not silent refresh, otherwise just show toast
        if (!silent) {
          await loadFeed(true, activeQuery); // Reset to top
        } else {
          // Silent refresh: reload in background without full-page loading
          await loadFeed(false, activeQuery);
        }
      }
      if (!silent) {
        addToast(`Found ${result.new_episodes} new episodes`, "success");
      }
    } catch (e: unknown) {
      if (!silent) {
        addToast("Refresh failed: " + getErrorMessage(e), "error");
      }
    } finally {
      if (silent) {
        setAutoRefreshing(false);
      } else {
        setRefreshing(false);
      }
    }
  }

  handleRefreshRef.current = handleRefresh;

  async function handleSubscribe() {
    try {
      setSubscribing(true);
      await podcastApi.subscribeToPodcast(feed?.rss_url ?? "");
      addToast("Subscribed successfully", "success");
      // Refresh data to update is_subscribed status
      setIsSubscribed(true);
    } catch (e: unknown) {
      addToast("Subscribe failed: " + getErrorMessage(e), "error");
    } finally {
      setSubscribing(false);
    }
  }

  function requestUnsubscribe() {
    setConfirmAction({
      isOpen: true,
      title: "Unsubscribe Podcast",
      message:
        "Are you sure you want to unsubscribe from this podcast? This action cannot be undone.",
      confirmText: "Unsubscribe",
      isDanger: true,
      onConfirm: async () => {
        try {
          await podcastApi.unsubscribeFromPodcast(feedId);
          addToast("Unsubscribed successfully", "success");
          navigate("/podcast");
        } catch (e: unknown) {
          addToast("Failed to unsubscribe: " + getErrorMessage(e), "error");
        } finally {
          setConfirmAction(null);
        }
      },
    });
  }

  const openTranscriptConfirmAction = useCallback(
    (request: TranscriptConfirmRequest) => {
      setConfirmAction({
        isOpen: true,
        title: request.title,
        message: request.message,
        confirmText: request.confirmText,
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
    [],
  );

  function handlePlayEpisode(episode: PodcastEpisode) {
    const action = resolvePodcastEpisodePlayAction({
      clickedEpisodeId: episode.id,
      currentEpisodeId: currentEpisode?.id,
      playbackErrorEpisodeId,
    });

    if (action === "toggle") {
      togglePlayPause();
    } else {
      const resumePosition = currentEpisode?.id === episode.id ? currentTime : null;
      playEpisode(episode, feed as PodcastFeed, resumePosition);
    }
  }

  async function handleToggleFavorite(episodeId: number) {
    const isFavorite = favoriteEpisodeIds.has(episodeId);
    try {
      setFavoriteLoading((prev) => ({ ...prev, [episodeId]: true }));
      if (isFavorite) {
        await podcastApi.removeFavoriteEpisode(episodeId);
        setFavoriteEpisodeIds((prev) => {
          const next = new Set(prev);
          next.delete(episodeId);
          return next;
        });
        addToast("Removed from favorites", "info");
      } else {
        await podcastApi.addFavoriteEpisode(episodeId);
        setFavoriteEpisodeIds((prev) => {
          const next = new Set(prev);
          next.add(episodeId);
          return next;
        });
        addToast("Added to favorites", "success");
      }
    } catch (e: unknown) {
      addToast("Favorite update failed: " + getErrorMessage(e), "error");
    } finally {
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
        localStatus: transcriptStatus[episodeId],
        isRetranscribing: retranscribingEpisodeIds[episodeId] === true,
      }),
    [retranscribingEpisodeIds, transcriptStatus],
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
  const visibleEpisodes = useMemo(
    () =>
      episodes.filter((episode) => {
        const isCurrentEpisode = currentEpisode?.id === episode.id;
        const isFinished = resolveEpisodeProgressSnapshot({
          episode,
          isCurrentEpisode,
          currentTime,
          duration,
          localState: localProgress[episode.id],
          finishedEpisodes,
        }).isFinished;

        return matchesEpisodeProgressFilter(progressFilter, isFinished);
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
  const emptyEpisodeMessage = episodeQuery
    ? "No episodes match this keyword."
    : progressFilter === "unfinished"
      ? "No unfinished episodes in this feed."
      : progressFilter === "finished"
        ? "No finished episodes in this feed."
        : "No episodes available in this feed.";
  const dismissTranscriptActionHint = useCallback(() => {
    dismissTranscriptLongPressHint();
    setShowTranscriptActionHint(false);
  }, []);

  // Handle intensive listening mode button click
  const handleIntensiveListening = useCallback(
    async (episode: PodcastEpisode, forceRestart = false) => {
      const status = resolveEpisodeTranscriptStatus(
        episode.id,
        episode.transcript_status,
      );

      if (status === "completed" && !forceRestart) {
        dismissTranscriptActionHint();
        // Navigate to unified player
        navigate(`/player/podcast/${episode.id}`);
        return;
      }

      if (isTranscriptActiveStatus(status) && !forceRestart) {
        addToast("Transcription in progress. Please wait...", "info");
        return;
      }

      if (!desktopRuntime) {
        addToast(
          "Podcast transcript generation currently requires desktop local audio.",
          "info",
        );
        return;
      }

      // Start transcription and client-side download in parallel
      try {
        if (forceRestart) {
          setRetranscribingEpisodeIds((prev) => ({
            ...prev,
            [episode.id]: true,
          }));
        } else {
          clearRetranscribingEpisode(episode.id);
        }
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "pending" }));

        await runPodcastLocalTranscriptionFlow({
          episodeId: episode.id,
          needsDownload: !offlineEpisodes.has(episode.id),
          ensureDownloaded: async () => {
            await startDownload(episode);
          },
          onStage: (stage) => {
            if (stage === "downloading") {
              addToast(
                forceRestart
                  ? "Downloading audio for retranscription..."
                  : "Downloading audio for transcription...",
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
                forceRestart
                  ? "Regenerating transcript from local audio..."
                  : "Generating transcript from local audio...",
                "info",
              );
              return;
            }
            addToast(
              forceRestart
                ? "Saving regenerated transcript..."
                : "Saving transcript...",
              "info",
            );
          },
          transcriptionRemoteUrl: settings.transcriptionRemoteUrl,
        });

        clearRetranscribingEpisode(episode.id);
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "completed" }));
        setEpisodes((prev) =>
          prev.map((item) =>
            item.id === episode.id
              ? { ...item, transcript_status: "completed" }
              : item,
          ),
        );
        addToast(
          forceRestart ? "Transcript regenerated." : "Transcript ready.",
          "success",
        );
        pollTranscriptStatusRef.current(episode.id);
      } catch (e: unknown) {
        clearRetranscribingEpisode(episode.id);
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "failed" }));
        addToast(getErrorMessage(e), "error");
      }
    },
    [
      navigate,
      addToast,
      clearRetranscribingEpisode,
      desktopRuntime,
      dismissTranscriptActionHint,
      offlineEpisodes,
      resolveEpisodeTranscriptStatus,
      settings.transcriptionRemoteUrl,
      startDownload,
    ],
  );

  // Poll transcript status
  const pollTranscriptStatus = useCallback(
    async (episodeId: number) => {
      const poll = async () => {
        try {
          // Use batch endpoint to get episode details
          const items = (await podcastApi.getEpisodesBatch([
            episodeId,
          ])) as EpisodeBatchItem[];
          const item = items?.[0];
          if (!item) return;

          // Note: batch endpoint returns { episode: {...}, feed: {...} }
          const status =
            item.episode?.transcript_status || item.transcript_status || "none";
          setTranscriptStatus((prev) => ({ ...prev, [episodeId]: status }));
          if (status !== "pending" && status !== "processing") {
            clearRetranscribingEpisode(episodeId);
          }

          // Update episode in list
          setEpisodes((prev) =>
            prev.map((e) =>
              e.id === episodeId ? { ...e, transcript_status: status } : e,
            ),
          );

          if (status === "completed") {
            addToast(
              "Transcript ready. Tap to enter intensive listening, press and hold to retranscribe.",
              "success",
            );
          } else if (status === "failed") {
            addToast("Transcription failed. Please try again.", "error");
          } else if (status === "pending" || status === "processing") {
            // Continue polling
            setTimeout(poll, 5000);
          }
        } catch (e: unknown) {
          console.error("Failed to poll transcript status:", e);
        }
      };

      poll();
    },
    [addToast, clearRetranscribingEpisode],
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
          addToast(
            "Transcription in progress. Press and hold to force restart if it seems stuck.",
            "info",
          );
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
    const desktopButtonClass = getTranscriptDesktopButtonClass(status);
    const pressHandlers = createTranscriptPressHandlers(episode, status);
    const title =
      status === "none"
        ? "Generate transcript for intensive listening"
        : getTranscriptActionMeta(status).title;

    return (
      <button
        onClick={pressHandlers.onClick}
        onPointerDown={pressHandlers.onPointerDown}
        onPointerUp={pressHandlers.onPointerUp}
        onPointerLeave={pressHandlers.onPointerLeave}
        onPointerCancel={pressHandlers.onPointerCancel}
        className={`flex-shrink-0 p-2 sm:p-3 rounded-lg transition-colors border border-transparent ${desktopButtonClass}`}
        title={title}
      >
        {shouldRenderTranscriptSpinner(status) ? (
          <Loader2 className="w-4 h-4 sm:w-5 sm:h-5 animate-spin" />
        ) : (
          <BookOpen className="w-4 h-4 sm:w-5 sm:h-5" />
        )}
      </button>
    );
  };

  const handleDownloadClick = useCallback(
    async (episode: PodcastEpisode) => {
      const episodeId = episode.id;

      // Check if already downloaded
      if (offlineEpisodes.has(episodeId)) {
        // Offer to remove
        setConfirmAction({
          isOpen: true,
          title: "Remove Download",
          message:
            "Are you sure you want to remove this episode from offline storage?",
          confirmText: "Remove",
          isDanger: true,
          onConfirm: async () => {
            await removeDownload(episodeId, episode.audio_url);
            setConfirmAction(null);
            addToast("Download removed", "info");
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

      // Start download
      startDownload(episode);
    },
    [
      offlineEpisodes,
      downloadState,
      removeDownload,
      startDownload,
      cancelDownload,
      addToast,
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
                className="text-accent-primary"
                strokeDasharray={`${state.progress} 100`}
                strokeLinecap="round"
              />
            </svg>

            {/* Progress Text (shown by default) */}
            <span className="absolute inset-0 flex items-center justify-center text-[10px] font-mono text-accent-primary group-hover:opacity-0 transition-opacity">
              {state.progress}%
            </span>

            {/* Cancel Button (shown on hover) */}
            <button
              onClick={(e: MouseEvent<HTMLButtonElement>) => {
                e.stopPropagation();
                cancelDownload(episode.id);
              }}
              className="absolute inset-0 flex items-center justify-center bg-text-primary/75 rounded-full opacity-0 group-hover:opacity-100 transition-opacity backdrop-blur-sm"
              title="Cancel download"
            >
              <span className="text-semantic-danger font-bold text-xs">✕</span>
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
          className="flex-shrink-0 p-2 sm:p-3 text-semantic-danger hover:bg-semantic-danger/10 rounded-lg transition-colors border border-transparent hover:border-semantic-danger/30"
          title={state.error || "Download failed. Click to retry."}
        >
          <AlertCircle className="w-4 h-4 sm:w-5 sm:h-5" />
        </button>
      );
    }

    if (isOffline || state.status === "done") {
      return (
        <button
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            handleDownloadClick(episode); // Will offer to remove
          }}
          className="flex-shrink-0 p-2 sm:p-3 text-semantic-success hover:bg-semantic-success/10 rounded-lg transition-colors border border-transparent hover:border-semantic-success/30"
          title="Downloaded. Click to remove."
        >
          <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5" />
        </button>
      );
    }

    // Default: not downloaded
    return (
      <button
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          handleDownloadClick(episode);
        }}
        className="flex-shrink-0 p-2 sm:p-3 text-text-muted hover:text-accent-primary hover:bg-accent-primary/10 rounded-lg transition-colors border border-transparent hover:border-accent-primary/20"
        title="Download for offline"
      >
        <Download className="w-4 h-4 sm:w-5 sm:h-5" />
      </button>
    );
  };

  if (loading) {
    return (
      <div className="flex h-safe-viewport items-center justify-center bg-bg-base">
        <Loader2 className="w-8 h-8 animate-spin text-accent-primary" />
      </div>
    );
  }

  if (error || !feed) {
    return (
      <div className="flex h-safe-viewport items-center justify-center bg-bg-base">
        <div className="text-center space-y-4">
          <p className="text-semantic-danger font-mono">
            {error || "Feed not found"}
          </p>
          <button
            onClick={() => navigate("/podcast")}
            className="text-accent-primary hover:underline font-mono text-sm uppercase tracking-wider"
          >
            Back to Library
          </button>
        </div>
      </div>
    );
  }

  const isRefreshing = refreshing || autoRefreshing;

  return (
    <div className="relative h-safe-viewport overflow-y-auto overscroll-y-contain bg-bg-base pb-32 font-sans text-text-primary">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
      <div className="fixed inset-0 opacity-30 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
      </div>
      <div
        className="fixed inset-0 opacity-[0.02] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)`,
          backgroundSize: "80px 80px",
        }}
      />

      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-border-default bg-bg-base/90 backdrop-blur-xl">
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
              className="w-10 h-10 rounded-full flex items-center justify-center bg-bg-surface border border-border text-text-secondary hover:text-text-primary hover:bg-bg-elevated transition-all group"
            >
              <ArrowLeft className="w-5 h-5 group-hover:-translate-x-0.5 transition-transform" />
            </button>

            <div className="flex items-center gap-3 flex-1 min-w-0">
              <div className="p-1.5 rounded bg-accent-primary/10 border border-accent-primary/20">
                <Rss className="w-4 h-4 text-accent-primary flex-shrink-0" />
              </div>
              <span className="text-sm font-mono text-text-secondary truncate uppercase tracking-wider">
                {feed.title}
              </span>
            </div>

            {/* Storage indicator */}
            {storageInfo && (
              <div className="hidden sm:flex items-center gap-2 text-[10px] text-text-muted font-mono border border-border px-2 py-1 rounded bg-bg-elevated/70">
                <HardDrive className="w-3 h-3" />
                <span>
                  {storageInfo.usedMB} MB / {storageInfo.quotaMB} MB
                </span>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-8 space-y-8 relative z-10">
        {/* Feed info card */}
        <div className="flex flex-col sm:flex-row gap-8 p-8 bg-bg-surface/95 backdrop-blur-md border border-border rounded-3xl relative overflow-hidden group">
          <div className="absolute inset-0 bg-gradient-to-r from-accent-primary/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-1000 pointer-events-none" />

          {feed.image_url ? (
            <div className="relative group/image flex-shrink-0 mx-auto sm:mx-0">
              <div className="absolute inset-0 bg-accent-primary/20 blur-xl opacity-0 group-hover/image:opacity-50 transition-opacity duration-500 rounded-full" />
              <img
                src={feed.image_url}
                alt={feed.title}
                referrerPolicy="no-referrer"
                className="w-40 h-40 sm:w-48 sm:h-48 rounded-2xl object-cover border border-border shadow-2xl relative z-10"
              />
            </div>
          ) : (
            <div className="w-40 h-40 sm:w-48 sm:h-48 rounded-2xl bg-gradient-to-br from-bg-elevated to-bg-surface flex items-center justify-center flex-shrink-0 mx-auto sm:mx-0 border border-border relative z-10">
              <Headphones className="w-16 h-16 text-text-muted" />
            </div>
          )}

          <div className="flex-1 min-w-0 space-y-6 relative z-10">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold font-serif text-text-primary tracking-tight leading-tight">
                {feed.title}
              </h1>
              {feed.author && (
                <p className="text-text-secondary mt-2 font-mono text-sm uppercase tracking-wider">
                  {feed.author}
                </p>
              )}
            </div>

            <div className="flex items-center gap-6 text-xs">
              <span className="text-accent-primary font-mono bg-accent-primary/10 px-2 py-1 rounded border border-accent-primary/20">
                {totalEpisodes} EPISODES
              </span>
              {offlineEpisodes.size > 0 && (
                <span className="flex items-center gap-1.5 text-semantic-success font-mono bg-semantic-success/10 px-2 py-1 rounded border border-semantic-success/20">
                  <CloudOff className="w-3 h-3" />
                  {offlineEpisodes.size} OFFLINE
                </span>
              )}
            </div>

            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
                <button
                  onClick={() => handleRefresh(false)}
                  disabled={isRefreshing}
                  className="col-span-1 inline-flex w-full items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold uppercase tracking-wider bg-bg-surface text-text-primary rounded-xl hover:bg-bg-elevated transition-colors border border-border disabled:opacity-60 disabled:cursor-not-allowed sm:w-auto"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${isRefreshing ? "animate-spin" : ""}`}
                  />
                  {isRefreshing ? "Refreshing" : "Refresh"}
                </button>

                {isSubscribed ? (
                  <button
                    onClick={requestUnsubscribe}
                    className="col-span-1 inline-flex w-full items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-semantic-danger bg-semantic-danger/5 hover:bg-semantic-danger/10 rounded-xl transition-colors border border-semantic-danger/10 hover:border-semantic-danger/30 sm:w-auto"
                  >
                    <Trash2 className="w-3 h-3" />
                    Unsubscribe
                  </button>
                ) : (
                  <button
                    onClick={handleSubscribe}
                    disabled={subscribing}
                    className="col-span-1 inline-flex w-full items-center justify-center gap-2 px-6 py-2.5 text-xs font-bold uppercase tracking-wider bg-accent-primary text-text-inverse rounded-xl hover:bg-accent-primary/90 transition-colors shadow-lg shadow-accent-primary/20 disabled:opacity-70 disabled:cursor-not-allowed sm:w-auto"
                  >
                    {subscribing ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Plus className="w-3 h-3" />
                    )}
                    Subscribe
                  </button>
                )}

                {feed.website_url && (
                  <a
                    href={feed.website_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="col-span-2 inline-flex w-full items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold uppercase tracking-wider bg-bg-surface text-text-primary rounded-xl hover:bg-bg-elevated transition-colors border border-border sm:col-auto sm:w-auto"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Website
                  </a>
                )}
              </div>

              {autoRefreshing && (
                <div className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-widest text-accent-primary/90 bg-accent-primary/10 border border-accent-primary/20 rounded-lg px-2 py-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Auto refreshing
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Description */}
        {feed.description && (
          <div className="bg-bg-surface/90 border border-border/60 p-6 rounded-2xl">
            <p className="text-text-secondary text-sm leading-relaxed font-serif">
              {feed.description}
            </p>
          </div>
        )}

        {/* Episodes list */}
        <div className="space-y-6">
          <div className="flex items-center justify-between gap-4 border-b border-border/60 pb-4">
            <h2 className="text-xl font-bold font-serif text-text-primary flex items-center gap-3">
              <span className="w-1.5 h-6 bg-accent-primary rounded-full" />
              Episodes
            </h2>
            <div
              className="flex items-center gap-1.5 text-[10px] text-text-muted font-mono uppercase tracking-widest cursor-help"
              title="RSS feeds typically only include recent episodes. The full archive may be available on the podcast's website or streaming platforms."
            >
              <Info className="w-3 h-3" />
              <span className="hidden sm:inline">RSS Limit Applied</span>
            </div>
          </div>

          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search episodes by keyword"
              className="w-full pl-10 pr-3 py-2.5 bg-bg-surface border border-border rounded-xl text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-primary/50"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {([
              ["all", "All"],
              ["unfinished", "Unfinished"],
              ["finished", "Finished"],
            ] as const).map(([value, label]) => {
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
                      ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
                      : "border-border bg-bg-surface text-text-muted hover:border-border-hover hover:text-text-primary"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {episodeQuery && (
            <p className="text-xs text-text-muted font-mono uppercase tracking-wider">
              Search: "{episodeQuery}" ({visibleEpisodes.length}/{totalEpisodes}{" "}
              shown)
            </p>
          )}

          <div className="space-y-3">
            {visibleEpisodes.length === 0 && (
              <div className="bg-bg-surface/90 border border-border/60 rounded-2xl p-8 text-center text-text-secondary text-sm">
                {emptyEpisodeMessage}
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
              const episodeTranscriptStatus = resolveEpisodeTranscriptStatus(
                episode.id,
                episode.transcript_status,
              );
              const transcriptActionMeta = getTranscriptActionMeta(
                episodeTranscriptStatus,
              );
              const transcriptBadgeMeta = getTranscriptBadgeMeta(
                episodeTranscriptStatus,
              );
              const transcriptActionIconKind = getTranscriptActionIconKind(
                episodeTranscriptStatus,
              );
              const transcriptStatusIconKind = getTranscriptStatusIconKind(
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
                      ? "text-semantic-danger bg-semantic-danger/10 border-semantic-danger/25"
                      : "text-text-secondary bg-bg-elevated border-border"
                  } border`,
                  title: favoriteEpisodeIds.has(episode.id)
                    ? "Remove from favorites"
                    : "Add to favorites",
                },
                {
                  icon: <ListPlus className="w-4 h-4" />,
                  onClick: () => setPlaylistDialogEpisode(episode),
                  className:
                    "text-text-secondary bg-bg-elevated border-border border",
                  title: "Add to playlist",
                },
                {
                  icon:
                    transcriptActionIconKind === "loader" ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <BookOpen className="w-4 h-4" />
                    ),
                  onClick: mobileTranscriptPressHandlers.onClick,
                  onPointerDown: mobileTranscriptPressHandlers.onPointerDown,
                  onPointerUp: mobileTranscriptPressHandlers.onPointerUp,
                  onPointerLeave: mobileTranscriptPressHandlers.onPointerLeave,
                  onPointerCancel:
                    mobileTranscriptPressHandlers.onPointerCancel,
                  disabled: isDownloading,
                  className: `${
                    isDownloading
                      ? "text-text-muted/50 bg-bg-elevated border-border/70"
                      : transcriptActionMeta.className
                  } border`,
                  // 移动端始终显示转录按钮，允许用户在下载时继续操作
                  title:
                    episodeTranscriptStatus === "none"
                      ? "Generate transcript"
                      : transcriptActionMeta.title,
                },
                {
                  icon: isDownloading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  ),
                  onClick: () => handleDownloadClick(episode),
                  disabled: isDownloading,
                  className: `${
                    isError
                      ? "text-semantic-danger bg-semantic-danger/10 border-semantic-danger/25"
                      : isDownloading || isOffline
                        ? "text-accent-primary bg-accent-primary/10 border-accent-primary/25"
                        : "text-text-muted bg-bg-elevated border-border"
                  } border`,
                  title: isOffline
                    ? "Downloaded. Click to remove."
                    : isDownloading
                      ? "Downloading..."
                      : isError
                        ? "Download failed. Click to retry."
                        : "Download for offline",
                },
              ];

              return (
                <div
                  key={episode.id}
                  ref={(node) => {
                    if (node) {
                      episodeCardRefs.current.set(episode.id, node);
                    } else {
                      episodeCardRefs.current.delete(episode.id);
                    }
                  }}
                >
                  <EpisodeSwipeCard
                    episodeId={episode.id}
                    actions={mobileActions}
                    expandedId={swipedEpisodeId}
                    onExpandedChange={setSwipedEpisodeId}
                    showSwipeHint={showSwipeHint}
                    swipeHintText="Swipe left for quick actions"
                    className={`${
                      isCurrentEpisode
                        ? "bg-accent-primary/10 border-accent-primary/30 shadow-[0_0_30px_rgba(var(--color-accent-primary-rgb),0.1)]"
                        : isFinished
                          ? "bg-bg-elevated/70 border-border/60 opacity-60 hover:opacity-100"
                          : "bg-bg-surface/95 backdrop-blur-sm border-border hover:border-border-hover hover:bg-bg-surface"
                    } border`}
                  >
                    <div className="flex items-center gap-3 sm:gap-4 p-3 sm:p-4">
                      <PodcastCoverPlayButton
                        imageUrl={episode.image_url || feed.image_url}
                        isCurrent={isCurrentEpisode}
                        isPlaying={isCurrentEpisode && isPlaying}
                        isLoading={isCurrentEpisode && isLoading}
                        isFinished={isFinished}
                        onClick={() => handlePlayEpisode(episode)}
                        sizeClassName="w-10 h-10 sm:w-12 sm:h-12"
                        iconClassName="w-4 h-4 sm:w-5 sm:h-5"
                        fallbackIconClassName="w-4 h-4"
                      />

                      <div className="flex-1 min-w-0 py-1">
                        <h3
                          className={`text-sm sm:text-base font-medium line-clamp-3 mb-1.5 transition-colors leading-snug ${
                            isCurrentEpisode
                              ? "text-accent-primary"
                              : isFinished
                                ? "text-text-muted line-through decoration-semantic-success/40"
                                : "text-text-primary group-hover:text-accent-primary/80"
                          }`}
                          title={episode.title}
                        >
                          {episode.title}
                          {isOffline && (
                            <CloudOff className="inline-block w-3 h-3 ml-1.5 text-semantic-success" />
                          )}
                        </h3>
                        <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-1 text-[10px] font-mono text-text-muted uppercase tracking-wider">
                          {episode.published_at && (
                            <span className="flex items-center gap-1.5">
                              <Clock className="w-3 h-3 text-text-muted/40" />
                              {formatDate(episode.published_at)}
                            </span>
                          )}
                          {episode.duration_seconds && (
                            <span className="flex items-center gap-1.5">
                              <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                              {formatDuration(episode.duration_seconds)}
                            </span>
                          )}
                          {(episode.file_size ?? 0) > 0 && (
                            <span className="flex items-center gap-1.5">
                              <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                              {formatFileSize(episode.file_size)}
                            </span>
                          )}
                          {/* Chapter Indicator */}
                          {episode.chapters && episode.chapters.length > 0 && (
                            <span className="text-accent-primary">
                              {episode.chapters.length} CH
                            </span>
                          )}
                          <span
                            className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md border ${transcriptBadgeMeta.className}`}
                          >
                            {transcriptStatusIconKind === "loader" ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : transcriptStatusIconKind === "alert" ? (
                              <AlertCircle className="w-3 h-3" />
                            ) : transcriptStatusIconKind === "check" ? (
                              <CheckCircle2 className="w-3 h-3" />
                            ) : (
                              <MinusCircle className="w-3 h-3" />
                            )}
                            {transcriptBadgeMeta.label}
                          </span>
                          {showTranscriptActionHint &&
                            transcriptHintEpisodeId === episode.id &&
                            episodeTranscriptStatus === "completed" && (
                              <span className="inline-flex items-center rounded-md border border-accent-primary/20 bg-accent-primary/10 px-2 py-0.5 text-[10px] font-medium normal-case tracking-normal text-accent-primary">
                                Tap to open. Press and hold to retranscribe.
                              </span>
                            )}
                          {(() => {
                            if (isFinished) {
                              // Badge removed in favor of Solid Green Check Button
                              return null;
                            }
                            if (position > 0) {
                              return (
                                <span className="text-accent-primary ml-auto">
                                  {progressPercent}% COMPLETE
                                </span>
                              );
                            }
                            return null;
                          })()}
                        </div>
                      </div>

                      {/* Desktop Action buttons - hidden on mobile */}
                      <div className="hidden sm:flex items-center gap-1">
                        <button
                          onClick={(e: MouseEvent<HTMLButtonElement>) => {
                            e.stopPropagation();
                            void handleToggleFavorite(episode.id);
                          }}
                          disabled={favoriteLoading[episode.id]}
                          className={`flex-shrink-0 p-3 rounded-xl transition-colors border border-transparent ${
                            favoriteEpisodeIds.has(episode.id)
                              ? "text-semantic-danger hover:bg-semantic-danger/10 hover:border-semantic-danger/30"
                              : "text-text-muted hover:text-semantic-danger hover:bg-semantic-danger/10 hover:border-semantic-danger/20"
                          }`}
                          title={
                            favoriteEpisodeIds.has(episode.id)
                              ? "Remove from favorites"
                              : "Add to favorites"
                          }
                        >
                          <Heart
                            className="w-5 h-5"
                            fill={
                              favoriteEpisodeIds.has(episode.id)
                                ? "currentColor"
                                : "none"
                            }
                          />
                        </button>
                        <button
                          onClick={(e: MouseEvent<HTMLButtonElement>) => {
                            e.stopPropagation();
                            setPlaylistDialogEpisode(episode);
                          }}
                          className="flex-shrink-0 p-3 text-text-muted hover:text-accent-primary hover:bg-accent-primary/10 rounded-xl transition-colors border border-transparent hover:border-accent-primary/20"
                          title="Add to playlist"
                        >
                          <ListPlus className="w-5 h-5" />
                        </button>
                        {/* Intensive listening - only show when not downloading or error */}
                        {!isDownloading &&
                          !isError &&
                          renderIntensiveListeningButton(episode)}
                        {renderDownloadButton(episode)}
                      </div>
                    </div>
                  </EpisodeSwipeCard>
                </div>
              );
            })}
          </div>

          {/* Load More Button */}
          {offset < totalEpisodes && (
            <div className="flex justify-center pt-8">
              <button
                onClick={loadMoreEpisodes}
                disabled={loadingMore}
                className="px-8 py-3 bg-bg-surface hover:bg-bg-elevated border border-border rounded-xl text-text-primary font-mono text-xs uppercase tracking-widest transition-colors flex items-center gap-3"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Loading...
                  </>
                ) : (
                  <>
                    <span>Load More Episodes</span>
                    <span className="text-text-muted">
                      ({Math.min(offset, totalEpisodes)} / {totalEpisodes})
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
              Cancel
            </DialogButton>
            <DialogButton
              variant={confirmAction?.isDanger ? "danger" : "primary"}
              onClick={confirmAction?.onConfirm}
            >
              {confirmAction?.confirmText || "Confirm"}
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
      />
    </div>
  );
}
