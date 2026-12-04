/**
 * Podcast Downloads View - Shows all downloaded episodes for offline playback.
 * Includes storage management and episode list with playback controls.
 */

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { authService } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { readPodcastLibraryEpisodes } from "@lumoralingo/shared/local-data";
import { useNavigate } from "react-router-dom";
import {
  Trash2,
  Loader2,
  AlertCircle,
  Music,
  BookOpen,
  CheckCircle2,
  Heart,
  ListPlus,
} from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import "../../components/ui/navigationEntrance.css";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import PlaylistPickerDialog from "../../components/podcast/PlaylistPickerDialog";
import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import { PodcastDownloadTaskRow } from "../../components/podcast/PodcastDownloadTaskRow";
import {
  PODCAST_EPISODE_ACTION_BUTTON_CLASS,
  PODCAST_EPISODE_ACTION_ICON_CLASS,
  PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS,
  PODCAST_EPISODE_COVER_ICON_CLASS,
  PODCAST_EPISODE_COVER_SIZE_CLASS,
  PODCAST_EPISODE_CURRENT_CARD_CLASS,
  PODCAST_EPISODE_FINISHED_CARD_CLASS,
  PODCAST_EPISODE_IDLE_CARD_CLASS,
  PODCAST_EPISODE_ROW_CONTENT_CLASS,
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
  usePodcast,
  usePodcastPlaybackProgress,
} from "../../context/PodcastContext";
import { useGlobalState } from "../../context/GlobalContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import * as podcastApi from "../../api/podcast";
import {
  addPodcastFavoriteEpisode,
  getPodcastFavoriteEpisodeIds,
  removePodcastFavoriteEpisode,
} from "../../utils/podcastFavorites";
import { useToast, Dialog, DialogButton } from "../../components/ui";
import {
  getTranscriptDesktopButtonClass,
  getTranscriptActionIconKind,
  getTranscriptActionMeta,
  getTranscriptBadgeMeta,
  getTranscriptStatusIconKind,
  isTranscriptActiveStatus,
  resolveTranscriptVisualState,
  shouldRenderTranscriptBadge,
  shouldRenderTranscriptSpinner,
  type TranscriptVisualState,
} from "../../components/podcast/transcriptStatus";
import {
  isDesktopRuntime,
  listDesktopTasks,
  removeDesktopTask,
  upsertDesktopTask,
} from "../../utils/desktopBridge";
import {
  cacheDesktopLocalPodcastEpisode,
  getLocalPodcastEpisodesBatch,
} from "../../utils/podcastLocalAdapter";
import { listDesktopExportedAudioRecordsAsync } from "../../utils/desktopAudioLibrary";
import { resumePendingPodcastLocalTranscriptionJobs } from "./runPodcastLocalTranscriptionFlow";
import { runDesktopPodcastTranscription } from "./runDesktopPodcastTranscription";
import {
  mapActiveTranscriptionJobsToTranscriptStatus,
  resolveLocalOnlyTranscriptStatus,
} from "./podcastTranscriptionJobs";
import {
  createTranscriptActionController,
  type TranscriptConfirmRequest,
} from "./transcriptActionBehavior";
import { resolvePodcastEpisodePlayAction } from "./podcastPlaybackAction";
import { resolveEpisodeProgressSnapshot } from "./podcastFeedProgressFilter";
import { formatDuration, getErrorMessage } from "./podcastFeedFormat";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";

interface PodcastFeed {
  id: number;
  title: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
}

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
  duration_seconds?: number;
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
  transcript_status?: string;
}

interface EpisodeBatchItem {
  episode: PodcastEpisode;
  feed: PodcastFeed | null;
  is_finished?: boolean;
  transcript_status?: string;
}

const TRANSCRIPTION_STATUS_POLL_INTERVAL_MS = 5000;

interface ConfirmAction {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  isDanger: boolean;
  onConfirm: () => Promise<void> | void;
}

export default function PodcastDownloadsView() {
  const [pageLifetime, setPageLifetime] = useState<AbortSignal>();
  useEffect(() => {
    const controller = new AbortController();
    setPageLifetime(controller.signal);
    return () => controller.abort();
  }, []);
  const capturePageGuard = useCallback(() => {
    const isRuntimeCurrent = authService.captureRuntimeGuard();
    return () =>
      Boolean(pageLifetime && !pageLifetime.aborted && isRuntimeCurrent());
  }, [pageLifetime]);
  const navigate = useNavigate();
  const {
    currentEpisode,
    playbackErrorEpisodeId,
    isPlaying,
    playEpisode,
    togglePlayPause,
    // Use context for offline state and downloads
    offlineEpisodes,
    offlineEpisodesLoading = false,
    offlineEpisodesError = false,
    reloadOfflineEpisodes,
    storageInfo,
    startDownload,
    removeDownload,
    downloadState,
    cancelDownload,
    finishedEpisodes,
  } = usePodcast();
  const { currentTime, duration } = usePodcastPlaybackProgress();
  const { addToast } = useToast();
  const { formatMessage, formatter, t } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();

  const [episodes, setEpisodes] = useState<EpisodeBatchItem[]>([]);
  const [loadedMetadataIdsKey, setLoadedMetadataIdsKey] = useState<
    string | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const metadataLoadVersionRef = useRef(0);
  const metadataScopeRef = useRef<string | null>(null);
  // storageInfo is now from context
  const [deleting, setDeleting] = useState<Record<number, boolean>>({});
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  // Transcription state: { [episodeId]: 'none' | 'pending' | 'processing' | 'completed' | 'failed' }
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const [favoriteEpisodeIds, setFavoriteEpisodeIds] = useState<Set<number>>(
    new Set(),
  );
  const [favoriteLoading, setFavoriteLoading] = useState<
    Record<number, boolean>
  >({});
  const [playlistDialogEpisode, setPlaylistDialogEpisode] =
    useState<PodcastEpisode | null>(null);
  const [swipedEpisodeId, setSwipedEpisodeId] = useState<
    number | string | null
  >(null);
  const [showSwipeHint, setShowSwipeHint] = useState(shouldShowSwipeHint);
  const [showTranscriptActionHint, setShowTranscriptActionHint] = useState(
    shouldShowTranscriptLongPressHint,
  );
  const syncedDesktopTaskSignaturesRef = useRef<Map<string, string>>(new Map());
  const desktopTaskSyncReadyRef = useRef(false);
  const desktopRuntime = isDesktopRuntime();
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const localOnlyMode =
    desktopRuntime && desktopRuntimeState?.desktopRuntimeMode === "local-only";
  const runtimeReady = !desktopRuntime || !desktopRuntimeState?.loading;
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
  const episodeMetadataIdsKey = useMemo(() => {
    const offlineIds = Array.from(offlineEpisodes);
    const downloadingIds = Object.entries(downloadState)
      .filter(
        ([_, state]) =>
          state.status === "downloading" || state.status === "error",
      )
      .map(([id]) => Number(id));

    return [...new Set([...offlineIds, ...downloadingIds])].join(",");
  }, [offlineEpisodes, downloadState]);
  const downloadsLoading =
    !runtimeReady ||
    offlineEpisodesLoading ||
    (!offlineEpisodesError &&
      (loading ||
        (episodes.length === 0 &&
          loadedMetadataIdsKey !== episodeMetadataIdsKey &&
          !loadError)));
  const showLoading = useDelayedLoading(downloadsLoading);
  const downloadsError = offlineEpisodesError
    ? t("podcast:downloads.unavailableMessage")
    : loadError;
  const transcriptHintEpisodeId = useMemo(
    () =>
      episodes.find(
        (item) =>
          resolveEpisodeTranscriptStatus(
            item.episode.id,
            item.episode.transcript_status,
          ) === "completed",
      )?.episode.id ?? null,
    [episodes, resolveEpisodeTranscriptStatus],
  );
  const playlistDialogItem = useMemo(
    () =>
      playlistDialogEpisode
        ? episodes.find((item) => item.episode.id === playlistDialogEpisode.id)
        : null,
    [episodes, playlistDialogEpisode],
  );
  const dismissTranscriptActionHint = useCallback(() => {
    dismissTranscriptLongPressHint();
    setShowTranscriptActionHint(false);
  }, []);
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

  const loadFavoriteIds = useCallback(async () => {
    try {
      const result = await getPodcastFavoriteEpisodeIds();
      setFavoriteEpisodeIds(new Set(result));
    } catch {
      setFavoriteEpisodeIds(new Set());
    }
  }, []);

  // Load offline episodes
  const loadEpisodes = useCallback(async () => {
    const loadVersion = ++metadataLoadVersionRef.current;
    if (!runtimeReady || offlineEpisodesLoading || offlineEpisodesError) {
      return;
    }
    const isCurrentRuntime = authService.captureRuntimeGuard();
    const isCurrent = () =>
      isCurrentRuntime() && metadataLoadVersionRef.current === loadVersion;
    const scope = authService.getSessionScope();
    if (metadataScopeRef.current !== scope) {
      metadataScopeRef.current = scope;
      setEpisodes([]);
    }
    const allIds = episodeMetadataIdsKey
      ? episodeMetadataIdsKey.split(",").map((id) => Number(id))
      : [];

    if (allIds.length === 0) {
      setEpisodes([]);
      setLoadedMetadataIdsKey(episodeMetadataIdsKey);
      setLoadError(null);
      setLoading(false);
      return;
    }

    const sortEpisodes = (items: Map<number, EpisodeBatchItem>) =>
      [...allIds]
        .reverse()
        .map((id) => items.get(id))
        .filter((item): item is EpisodeBatchItem => Boolean(item));
    const retained = new Map<number, EpisodeBatchItem>();
    setLoading(true);
    setLoadError(null);
    try {
      if (desktopRuntime && !localOnlyMode && scope) {
        const records = await listDesktopExportedAudioRecordsAsync().catch(
          () => [],
        );
        if (!isCurrent()) return;
        const requestedIds = new Set(allIds);
        for (const { episodeId, record } of records) {
          if (!requestedIds.has(episodeId) || !record.sourceTitle) continue;
          // The index owns the file and title, not publisher URLs or feeds.
          retained.set(episodeId, {
            episode: {
              id: episodeId,
              title: record.sourceTitle,
              audio_url: "",
            },
            feed: null,
          });
        }
        if (retained.size) {
          setEpisodes((previous) =>
            sortEpisodes(
              new Map([
                ...retained,
                ...previous.map((item) => [item.episode.id, item] as const),
              ]),
            ),
          );
          setLoadedMetadataIdsKey(episodeMetadataIdsKey);
          setLoading(false);
        }
      }

      const episodesData = localOnlyMode
        ? await getLocalPodcastEpisodesBatch(allIds)
        : ((await readPodcastLibraryEpisodes(allIds))
            .data as EpisodeBatchItem[]);
      if (!isCurrent()) return;
      const sortedEpisodes = sortEpisodes(
        new Map([
          ...retained,
          ...episodesData.map((item) => [item.episode.id, item] as const),
        ]),
      );
      const nextEpisodes = localOnlyMode
        ? sortedEpisodes.map((item) => ({
            ...item,
            episode: {
              ...item.episode,
              transcript_status: resolveLocalOnlyTranscriptStatus(
                item.episode.id,
                item.episode.transcript_status,
              ),
            },
          }))
        : sortedEpisodes;

      setEpisodes(nextEpisodes);
      setLoadedMetadataIdsKey(episodeMetadataIdsKey);
      setLoading(false);
      let activeJobStatuses: Record<number, string> = {};
      if (!localOnlyMode && nextEpisodes.length > 0) {
        // Online transcription status must not hide saved episodes offline.
        const jobs = await podcastApi
          .getPodcastTranscriptionJobsBatch(
            nextEpisodes.map((item) => item.episode.id),
          )
          .catch(() => ({ jobs: {} }));
        if (!isCurrent()) return;
        activeJobStatuses = mapActiveTranscriptionJobsToTranscriptStatus(jobs);
      }
      if (nextEpisodes.length > 0) {
        setTranscriptStatus((prev) => ({
          ...prev,
          ...Object.fromEntries(
            nextEpisodes.map((item) => [
              item.episode.id,
              activeJobStatuses[item.episode.id] ||
                item.episode.transcript_status ||
                item.transcript_status ||
                "none",
            ]),
          ),
        }));
      }
    } catch (e: unknown) {
      if (!isCurrent() || retained.size) return;
      setLoadError(
        getErrorMessage(
          e,
          {
            titleDescriptor: describeMessage(
              "podcast:downloads.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:downloads.unavailableMessage",
            ),
          },
          "podcast.downloads.load",
        ),
      );
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [
    desktopRuntime,
    episodeMetadataIdsKey,
    localOnlyMode,
    runtimeReady,
    offlineEpisodesLoading,
    offlineEpisodesError,
  ]);

  useEffect(() => {
    // Metadata reloads only when the ordered episode ID set changes; progress renders from downloadState.
    void loadEpisodes();
    return () => {
      metadataLoadVersionRef.current += 1;
    };
  }, [loadEpisodes]);

  const retryDownloads = () => {
    if (offlineEpisodesError) reloadOfflineEpisodes();
    else void loadEpisodes();
  };

  const activeTranscriptEpisodeIdsKey = useMemo(
    () =>
      episodes
        .filter((item) =>
          isTranscriptActiveStatus(
            resolveEpisodeTranscriptStatus(
              item.episode.id,
              item.episode.transcript_status,
            ),
          ),
        )
        .map((item) => item.episode.id)
        .join(","),
    [episodes, resolveEpisodeTranscriptStatus],
  );

  useEffect(() => {
    if (!activeTranscriptEpisodeIdsKey) {
      return;
    }

    const interval = window.setInterval(() => {
      void loadEpisodes();
    }, TRANSCRIPTION_STATUS_POLL_INTERVAL_MS);

    return () => window.clearInterval(interval);
  }, [activeTranscriptEpisodeIdsKey, loadEpisodes]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    const isSurfaceCurrent = capturePageGuard();
    if (!isSurfaceCurrent()) return;
    void resumePendingPodcastLocalTranscriptionJobs({
      onCompleted: (episodeId) => {
        if (!isSurfaceCurrent()) return;
        setTranscriptStatus((prev) => ({ ...prev, [episodeId]: "completed" }));
        setEpisodes((prev) =>
          prev.map((item) =>
            item.episode.id === episodeId
              ? {
                  ...item,
                  episode: { ...item.episode, transcript_status: "completed" },
                }
              : item,
          ),
        );
      },
      onFailed: (episodeId, error) => {
        if (!isSurfaceCurrent()) return;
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
  }, [addToast, capturePageGuard, desktopRuntime, offlineEpisodes]);

  useEffect(() => {
    void loadFavoriteIds();
  }, [loadFavoriteIds]);

  useEffect(() => {
    const seen = localStorage.getItem("podcast_downloads_swipe_hint_seen_v1");
    if (!seen) {
      setShowSwipeHint(true);
    }
  }, []);

  const handlePlay = (item: EpisodeBatchItem) => {
    setSwipedEpisodeId(null);
    const action = resolvePodcastEpisodePlayAction({
      clickedEpisodeId: item.episode.id,
      currentEpisodeId: currentEpisode?.id,
      playbackErrorEpisodeId,
    });

    if (action === "toggle") {
      togglePlayPause();
    } else {
      const resumePosition =
        currentEpisode?.id === item.episode.id ? currentTime : null;
      playEpisode(item.episode, item.feed, resumePosition, null, {
        mode: "single",
        sourceName: t("podcast:tabs.downloads"),
        entryPoint: "downloads",
        orderMode: "ordered",
      });
    }
  };

  const handleDelete = async (item: EpisodeBatchItem) => {
    const episodeId = item.episode.id;

    // If it's downloading, cancel it
    if (downloadState[episodeId]?.status === "downloading") {
      cancelDownload(episodeId);
      setEpisodes((prev) => prev.filter((ep) => ep.episode.id !== episodeId));
      setSwipedEpisodeId(null);
      return;
    }

    setDeleting((prev) => ({ ...prev, [episodeId]: true }));

    try {
      const success = await removeDownload(episodeId, item.episode.audio_url);
      if (success) {
        // List update is handled by useEffect on offlineEpisodes change
        // but we can optimistically filter locally to avoid flicker
        setEpisodes((prev) => prev.filter((ep) => ep.episode.id !== episodeId));
        setSwipedEpisodeId(null);
        addToast(t("podcast:downloads.episodeRemoved"), "success");
      } else {
        addToast(
          getErrorMessage(
            { code: "podcast_download_remove_failed" },
            describeMessage("podcast:downloads.removeFailed"),
            "podcast.download.remove",
          ),
          "error",
        );
      }
    } catch (e: unknown) {
      addToast(
        getErrorMessage(
          e,
          describeMessage("podcast:downloads.removeFailed"),
          "podcast.download.remove",
        ),
        "error",
      );
    } finally {
      setDeleting((prev) => ({ ...prev, [episodeId]: false }));
    }
  };

  const taskItems = episodes
    .map((item) => {
      const episodeId = item.episode.id;
      const download = downloadState[episodeId];
      const transcript = resolveEpisodeTranscriptStatus(
        episodeId,
        item.episode.transcript_status,
      );

      if (download?.status === "downloading") {
        return {
          id: `dl-${episodeId}`,
          title: item.episode.title,
          category: "download" as const,
          status: "in_progress" as const,
          detail: `${download.progress}%`,
          episode: item.episode,
        };
      }

      if (download?.status === "error") {
        return {
          id: `dl-err-${episodeId}`,
          title: item.episode.title,
          category: "download" as const,
          status: "error" as const,
          detail: download.error || "failed",
          episode: item.episode,
        };
      }

      if (isTranscriptActiveStatus(transcript)) {
        return {
          id: `tx-${episodeId}`,
          title: item.episode.title,
          category: "transcript" as const,
          status: "in_progress" as const,
          detail: transcript,
          episode: item.episode,
        };
      }

      if (transcript === "failed") {
        return {
          id: `tx-err-${episodeId}`,
          title: item.episode.title,
          category: "transcript" as const,
          status: "error" as const,
          detail: "failed",
          episode: item.episode,
        };
      }

      return null;
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const storagePercent =
    storageInfo && storageInfo.quota > 0
      ? Math.min(Math.round((storageInfo.used / storageInfo.quota) * 100), 100)
      : null;

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    let cancelled = false;
    const syncTimer = setTimeout(() => {
      void (async () => {
        const desiredTasks = new Map<
          string,
          {
            title: string;
            category: "transcript";
            status: "in_progress" | "error";
            detail?: string;
          }
        >();

        for (const task of taskItems) {
          if (task.category !== "transcript") {
            continue;
          }
          const taskId = `podcast:${task.id}`;
          desiredTasks.set(taskId, {
            title: task.title,
            category: task.category,
            status: task.status,
            detail: task.detail,
          });
        }

        if (!desktopTaskSyncReadyRef.current) {
          const existing = await listDesktopTasks();
          if (cancelled) {
            return;
          }
          for (const existingTask of existing) {
            if (
              !existingTask.id.startsWith("podcast:tx-") &&
              !existingTask.id.startsWith("podcast:tx-err-")
            ) {
              continue;
            }
            if (desiredTasks.has(existingTask.id)) {
              continue;
            }
            await removeDesktopTask(existingTask.id);
          }
          if (cancelled) {
            return;
          }
          syncedDesktopTaskSignaturesRef.current.clear();
          desktopTaskSyncReadyRef.current = true;
        }

        const nextSignatures = new Map<string, string>();
        for (const [taskId, task] of desiredTasks) {
          if (cancelled) {
            return;
          }

          const signature = `${task.title}|${task.category}|${task.status}|${task.detail || ""}`;
          nextSignatures.set(taskId, signature);

          if (
            syncedDesktopTaskSignaturesRef.current.get(taskId) === signature
          ) {
            continue;
          }

          await upsertDesktopTask({
            id: taskId,
            title: task.title,
            category: task.category,
            status: task.status,
            detail: task.detail,
          });
        }

        for (const taskId of syncedDesktopTaskSignaturesRef.current.keys()) {
          if (cancelled) {
            return;
          }
          if (nextSignatures.has(taskId)) {
            continue;
          }
          await removeDesktopTask(taskId);
        }

        if (!cancelled) {
          syncedDesktopTaskSignaturesRef.current = nextSignatures;
        }
      })();
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(syncTimer);
    };
  }, [desktopRuntime, taskItems]);

  const handleToggleFavorite = async (episodeId: number) => {
    const isFavorite = favoriteEpisodeIds.has(episodeId);
    const item = episodes.find((entry) => entry.episode.id === episodeId);
    try {
      setFavoriteLoading((prev) => ({ ...prev, [episodeId]: true }));
      if (isFavorite) {
        await removePodcastFavoriteEpisode(
          item?.episode || episodeId,
          item?.feed,
        );
        setFavoriteEpisodeIds((prev) => {
          const next = new Set(prev);
          next.delete(episodeId);
          return next;
        });
        addToast(t("podcast:favorite.removed"), "info");
      } else {
        await addPodcastFavoriteEpisode(item?.episode || episodeId, item?.feed);
        setFavoriteEpisodeIds((prev) => {
          const next = new Set(prev);
          next.add(episodeId);
          return next;
        });
        addToast(t("podcast:favorite.added"), "success");
      }
      setSwipedEpisodeId(null);
    } catch (e: unknown) {
      addToast(
        getErrorMessage(
          e,
          describeMessage("podcast:errors.favoriteUpdate"),
          "podcast.favorite.update",
        ),
        "error",
      );
    } finally {
      setFavoriteLoading((prev) => ({ ...prev, [episodeId]: false }));
    }
  };

  // Handle intensive listening mode button click
  const handleIntensiveListening = useCallback(
    async (episode: PodcastEpisode, forceRestart = false) => {
      const item = episodes.find((entry) => entry.episode.id === episode.id);
      const feed = item?.feed;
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
        addToast(t("podcast:transcription.inProgressMessage"), "info");
        return;
      }

      if (!desktopRuntime) {
        addToast(t("podcast:feed.transcript.desktopRequired"), "info");
        return;
      }

      const isSurfaceCurrent = capturePageGuard();
      let acceptedExecutor: "publisher_url" | "desktop_local" | undefined;
      try {
        const completed = await runDesktopPodcastTranscription({
          episodeId: episode.id,
          force: forceRestart,
          localOnly: localOnlyMode,
          isSurfaceCurrent,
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
            if (executor === "desktop_local")
              void cacheDesktopLocalPodcastEpisode(
                { ...episode, transcript_status: "pending" },
                feed,
              );
          },
          needsDownload: !offlineEpisodes.has(episode.id),
          ensureDownloaded: async () => {
            void cacheDesktopLocalPodcastEpisode(episode, feed);
            await startDownload(episode);
          },
          onStage: (stage) => {
            if (!isSurfaceCurrent()) return;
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

        if (!completed || !isSurfaceCurrent()) return;
        clearRetranscribingEpisode(episode.id);
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "completed" }));
        void cacheDesktopLocalPodcastEpisode(
          { ...episode, transcript_status: "completed" },
          feed,
        );
        setEpisodes((prev) =>
          prev.map((item) =>
            item.episode.id === episode.id
              ? {
                  ...item,
                  episode: { ...item.episode, transcript_status: "completed" },
                }
              : item,
          ),
        );
        addToast(
          t(
            forceRestart
              ? "podcast:feed.transcript.regeneratedToast"
              : "podcast:feed.transcript.readyToast",
          ),
          "success",
        );
      } catch (e: unknown) {
        if (!isSurfaceCurrent()) return;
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
      dismissTranscriptActionHint,
      capturePageGuard,
      episodes,
      localOnlyMode,
      offlineEpisodes,
      resolveEpisodeTranscriptStatus,
      settings.transcriptionRemoteUrl,
      startDownload,
      desktopRuntime,
      t,
    ],
  );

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
    [addToast, handleIntensiveListening, openTranscriptConfirmAction, t],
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
        ? t("podcast:feed.transcript.generateForIntensive")
        : formatMessage(getTranscriptActionMeta(status).title);

    return (
      <button
        onClick={pressHandlers.onClick}
        onPointerDown={pressHandlers.onPointerDown}
        onPointerUp={pressHandlers.onPointerUp}
        onPointerLeave={pressHandlers.onPointerLeave}
        onPointerCancel={pressHandlers.onPointerCancel}
        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} ${desktopButtonClass}`}
        title={title}
      >
        {shouldRenderTranscriptSpinner(status) ? (
          <Loader2
            className={`${PODCAST_EPISODE_ACTION_ICON_CLASS} animate-spin`}
          />
        ) : (
          <BookOpen className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
        )}
      </button>
    );
  };

  useDetailedActivitySource({
    ownerId: "web:podcast-downloads",
    domain: "podcast",
    activity: "browsing",
    title: t("podcast:downloads.activityTitle"),
    data: {
      view: "downloads",
      loading,
      episodeCount: episodes.length,
      offlineCount: offlineEpisodes.size,
      downloadingCount: Object.values(downloadState).filter(
        (state) => state.status === "downloading",
      ).length,
      retranscribingCount: Object.values(retranscribingEpisodeIds).filter(
        Boolean,
      ).length,
      visibleEpisodes: episodes.slice(0, 12).map((item) => ({
        id: item.episode.id,
        title: item.episode.title,
        feedId: item.feed?.id,
        feedTitle: item.feed?.title,
        positionSec: item.episode.position_seconds,
        durationSec: item.episode.duration_seconds,
        finished: item.episode.is_finished ?? item.is_finished,
        offline: offlineEpisodes.has(item.episode.id),
        downloadStatus: downloadState[item.episode.id]?.status,
        transcriptStatus:
          transcriptStatus[item.episode.id] || item.episode.transcript_status,
      })),
      storage: storageInfo
        ? { usedMB: storageInfo.usedMB, quotaMB: storageInfo.quotaMB }
        : undefined,
      currentEpisode: currentEpisode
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

  return (
    <PodcastLayout title={t("podcast:tabs.downloads")}>
      <div className="space-y-5 sm:space-y-6">
        <div className="flex flex-col items-center gap-1.5 text-center">
          <div
            role="status"
            aria-label={t("podcast:downloads.statusA11y")}
            className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-text-muted"
          >
            <span>
              {t("podcast:counts.episode", {
                count: episodes.length,
                formattedCount: formatter.formatNumber(episodes.length),
              })}
            </span>
            {storageInfo && (
              <>
                <span className="h-1 w-1 rounded-full bg-text-muted/40" />
                <span>
                  {t("podcast:downloads.storageUsed", {
                    size: formatter.formatFileSize(storageInfo.used),
                  })}
                </span>
              </>
            )}
            {storagePercent !== null && (
              <>
                <span className="h-1 w-1 rounded-full bg-text-muted/40" />
                <span>
                  {t("podcast:downloads.storagePercent", {
                    percent: formatter.formatNumber(storagePercent / 100, {
                      style: "percent",
                      maximumFractionDigits: 0,
                    }),
                  })}
                </span>
              </>
            )}
          </div>
        </div>

        {downloadsError && episodes.length > 0 ? (
          <section
            role="status"
            className="rounded-2xl border border-status-warning-fg/30 bg-status-warning-fg/10 p-4 text-sm text-status-warning-fg"
          >
            <p>
              {t("podcast:downloads.currentListShown", {
                message: downloadsError,
              })}
            </p>
            <button
              type="button"
              onClick={retryDownloads}
              className="mt-2 rounded-lg border border-status-warning-fg/40 px-3 py-2 font-semibold hover:bg-status-warning-fg/10"
            >
              {t("common:actions.retry")}
            </button>
          </section>
        ) : null}

        {/* Episode list */}
        {downloadsLoading && episodes.length === 0 ? (
          <div
            role={showLoading ? "status" : undefined}
            className="flex flex-col items-center justify-center gap-4 py-24 opacity-50"
          >
            {showLoading ? (
              <>
                <Loader2
                  aria-hidden="true"
                  className="h-10 w-10 animate-spin text-action-primary-bg"
                />
                <span className="text-xs font-mono uppercase tracking-widest text-text-muted">
                  {t("podcast:downloads.loading")}
                </span>
              </>
            ) : null}
          </div>
        ) : downloadsError && episodes.length === 0 ? (
          <section
            role="alert"
            className="navigation-content-entrance mx-auto max-w-xl rounded-2xl border border-status-error-fg/30 bg-status-error-fg/10 p-5 text-center text-status-error-fg"
          >
            <p>{downloadsError}</p>
            <button
              type="button"
              onClick={retryDownloads}
              className="mt-3 rounded-lg border border-status-error-fg/40 px-3 py-2 text-sm font-semibold hover:bg-status-error-fg/10"
            >
              {t("common:actions.retry")}
            </button>
          </section>
        ) : episodes.length === 0 ? (
          <div className="navigation-content-entrance flex flex-col items-center justify-center py-24 gap-6">
            <div className="p-6 bg-surface-raised/60 border border-border/60 rounded-full">
              <Music className="w-12 h-12 text-text-muted" />
            </div>
            <div className="text-center">
              <p className="text-lg font-serif text-text-primary">
                {t("podcast:downloads.emptyTitle")}
              </p>
              <p className="text-sm text-text-muted mt-2 font-light max-w-xs mx-auto">
                {t("podcast:downloads.emptyMessage")}
              </p>
            </div>
            <button
              onClick={() => navigate("/podcast")}
              className="px-8 py-3 bg-action-primary-bg text-text-inverse font-bold uppercase tracking-wider text-xs rounded-xl hover:bg-action-primary-bg/90 transition-all shadow-lg shadow-action-primary-bg/20"
            >
              {t("podcast:downloads.browseLibrary")}
            </button>
          </div>
        ) : (
          <div className="navigation-content-entrance grid grid-cols-1">
            {episodes.some(
              ({ episode }) => downloadState[episode.id]?.status === "error",
            ) && (
              <p className="mb-2 text-xs leading-relaxed text-text-muted">
                {t("podcast:downloads.failedNotSaved")}
              </p>
            )}
            {showSwipeHint && (
              <div className="sm:hidden flex items-center justify-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-text-muted bg-surface-card/90 border border-border rounded-xl px-3 py-2">
                <BackChevronIcon className="w-3.5 h-3.5" />
                {t("podcast:downloads.swipeHint")}
              </div>
            )}
            {episodes.map((item) => {
              const isCurrentEpisode = currentEpisode?.id === item.episode.id;
              const ep = item.episode;
              const dState = downloadState[ep.id];
              const isDownloading = dState?.status === "downloading";
              const isError = dState?.status === "error";
              const coverImageUrl =
                resolveListCoverImageUrl(ep) ||
                resolveListCoverImageUrl(item.feed);
              if (isDownloading || isError) {
                return (
                  <PodcastDownloadTaskRow
                    key={ep.id}
                    title={ep.title}
                    artworkUrl={coverImageUrl}
                    status={isError ? "error" : "downloading"}
                    progress={(dState?.progress ?? 0) / 100}
                    errorCode={dState?.errorCode}
                    retryable={dState?.retryable}
                    onRetry={() => {
                      void cacheDesktopLocalPodcastEpisode(ep, item.feed);
                      void startDownload(ep);
                    }}
                    onCancel={() => cancelDownload(ep.id)}
                  />
                );
              }
              const mobileTranscriptStatus = resolveEpisodeTranscriptStatus(
                ep.id,
                ep.transcript_status,
              );
              const transcriptActionMeta = getTranscriptActionMeta(
                mobileTranscriptStatus,
              );
              const transcriptBadgeMeta = getTranscriptBadgeMeta(
                mobileTranscriptStatus,
              );
              const transcriptActionIconKind = getTranscriptActionIconKind(
                mobileTranscriptStatus,
              );
              const transcriptStatusIconKind = getTranscriptStatusIconKind(
                mobileTranscriptStatus,
              );
              const mobileTranscriptPressHandlers =
                createTranscriptPressHandlers(ep, mobileTranscriptStatus, {
                  closeSwipeRail: true,
                });

              const { progressPercent, isFinished } =
                resolveEpisodeProgressSnapshot({
                  episode: {
                    ...ep,
                    is_finished: ep.is_finished || item.is_finished,
                  },
                  isCurrentEpisode: isCurrentEpisode,
                  currentTime,
                  duration,
                  localState: undefined,
                  finishedEpisodes,
                });
              const isCurrentAndPlaying = isCurrentEpisode && isPlaying;
              const listeningStatusId = `podcast-download-${ep.id}-listening-status`;

              const mobileActions: SwipeAction[] = [
                {
                  icon: (
                    <Heart
                      className="w-4 h-4"
                      fill={
                        favoriteEpisodeIds.has(ep.id) ? "currentColor" : "none"
                      }
                    />
                  ),
                  onClick: () => void handleToggleFavorite(ep.id),
                  disabled: favoriteLoading[ep.id],
                  className: `${
                    favoriteEpisodeIds.has(ep.id)
                      ? "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25"
                      : "text-text-secondary bg-surface-raised border-border"
                  } border`,
                  title: t(
                    favoriteEpisodeIds.has(ep.id)
                      ? "podcast:actions.removeFromFavorites"
                      : "podcast:actions.addToFavorites",
                  ),
                },
                {
                  icon: <ListPlus className="w-4 h-4" />,
                  onClick: () => setPlaylistDialogEpisode(ep),
                  className:
                    "text-text-secondary bg-surface-raised border-border border",
                  title: t("podcast:actions.addEpisodeToPlaylist"),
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
                  className: `${transcriptActionMeta.className} border`,
                  title:
                    mobileTranscriptStatus === "none"
                      ? t("podcast:feed.transcript.generate")
                      : formatMessage(transcriptActionMeta.title),
                },
                {
                  icon: deleting[ep.id] ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  ),
                  onClick: () => void handleDelete(item),
                  disabled: deleting[ep.id],
                  className:
                    "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25 border",
                  title: t("podcast:actions.deleteDownloadedEpisode"),
                },
              ];

              return (
                <EpisodeSwipeCard
                  key={ep.id}
                  episodeId={ep.id}
                  actions={mobileActions}
                  expandedId={swipedEpisodeId}
                  onExpandedChange={setSwipedEpisodeId}
                  showSwipeHint={showSwipeHint}
                  className={`${
                    isCurrentEpisode
                      ? PODCAST_EPISODE_CURRENT_CARD_CLASS
                      : isFinished
                        ? PODCAST_EPISODE_FINISHED_CARD_CLASS
                        : PODCAST_EPISODE_IDLE_CARD_CLASS
                  } mb-2 border sm:rounded-lg`}
                >
                  <div className={PODCAST_EPISODE_ROW_CONTENT_CLASS}>
                    <PodcastCoverPlayButton
                      imageUrl={coverImageUrl}
                      isCurrent={isCurrentEpisode}
                      isPlaying={isCurrentAndPlaying}
                      isFinished={isFinished}
                      aria-describedby={
                        isFinished ? listeningStatusId : undefined
                      }
                      onClick={() => handlePlay(item)}
                      sizeClassName={PODCAST_EPISODE_COVER_SIZE_CLASS}
                      iconClassName={PODCAST_EPISODE_COVER_ICON_CLASS}
                      fallbackIconClassName={
                        PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS
                      }
                    />

                    {/* Episode info */}
                    <div className="flex-1 min-w-0 py-1">
                      <h3
                        className={`text-sm sm:text-base font-medium line-clamp-2 mb-1.5 transition-colors leading-snug ${
                          isFinished
                            ? "text-text-muted line-through decoration-status-success-fg/40"
                            : isCurrentEpisode
                              ? "text-action-primary-bg"
                              : "text-text-primary group-hover:text-action-primary-bg/80"
                        }`}
                      >
                        {ep.title}
                      </h3>
                      {isFinished ? (
                        <span id={listeningStatusId} className="sr-only">
                          {t("podcast:status.completed")}
                        </span>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-1 text-[10px] font-mono text-text-muted uppercase tracking-wider">
                        {item.feed && (
                          <span className="truncate max-w-[150px] text-text-secondary font-bold">
                            {item.feed.title}
                          </span>
                        )}

                        {ep.duration_seconds && (
                          <span className="flex items-center gap-1.5">
                            <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                            {formatDuration(ep.duration_seconds, formatter)}
                          </span>
                        )}

                        {shouldRenderTranscriptBadge(mobileTranscriptStatus) &&
                          !(
                            desktopRuntime &&
                            mobileTranscriptStatus === "completed"
                          ) && (
                            <span
                              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md border ${transcriptBadgeMeta.className}`}
                            >
                              {transcriptStatusIconKind === "loader" ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : transcriptStatusIconKind === "alert" ? (
                                <AlertCircle className="w-3 h-3" />
                              ) : (
                                <CheckCircle2 className="w-3 h-3" />
                              )}
                              {formatMessage(transcriptBadgeMeta.label)}
                            </span>
                          )}
                        {showTranscriptActionHint &&
                          transcriptHintEpisodeId === ep.id &&
                          mobileTranscriptStatus === "completed" && (
                            <span className="inline-flex items-center rounded-md border border-action-primary-bg/20 bg-action-primary-bg/10 px-2 py-0.5 text-[10px] font-medium normal-case tracking-normal text-action-primary-bg">
                              {t("podcast:feed.transcript.readyLongPressHint")}
                            </span>
                          )}

                        {!isFinished && progressPercent > 0 && (
                          <span className="text-action-primary-bg ms-auto font-bold animate-in fade-in duration-500">
                            {t("podcast:feed.episodeState.progress", {
                              progress: formatter.formatNumber(
                                progressPercent / 100,
                                {
                                  style: "percent",
                                  maximumFractionDigits: 0,
                                },
                              ),
                            })}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Action buttons */}
                    {/* Desktop/tablet actions */}
                    <div className="hidden items-center gap-1 sm:flex">
                      <button
                        onClick={(e: MouseEvent<HTMLButtonElement>) => {
                          e.stopPropagation();
                          void handleToggleFavorite(ep.id);
                        }}
                        disabled={favoriteLoading[ep.id]}
                        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} ${
                          favoriteEpisodeIds.has(ep.id)
                            ? "text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/30"
                            : "text-text-muted hover:text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/20"
                        }`}
                        title={
                          favoriteEpisodeIds.has(ep.id)
                            ? t("podcast:actions.removeFromFavorites")
                            : t("podcast:actions.addToFavorites")
                        }
                      >
                        <Heart
                          className={PODCAST_EPISODE_ACTION_ICON_CLASS}
                          fill={
                            favoriteEpisodeIds.has(ep.id)
                              ? "currentColor"
                              : "none"
                          }
                        />
                      </button>

                      <button
                        onClick={(e: MouseEvent<HTMLButtonElement>) => {
                          e.stopPropagation();
                          setPlaylistDialogEpisode(ep);
                        }}
                        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-action-primary-bg/20 hover:bg-action-primary-bg/10 hover:text-action-primary-bg`}
                        title={t("podcast:actions.addEpisodeToPlaylist")}
                      >
                        <ListPlus
                          className={PODCAST_EPISODE_ACTION_ICON_CLASS}
                        />
                      </button>

                      {renderIntensiveListeningButton(ep)}

                      {/* Delete saved audio */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDelete(item);
                        }}
                        disabled={deleting[ep.id]}
                        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} relative z-10 text-text-muted/70 hover:border-status-error-fg/20 hover:bg-status-error-fg/10 hover:text-status-error-fg`}
                        title={t("podcast:actions.deleteDownloadedEpisode")}
                      >
                        {deleting[ep.id] ? (
                          <Loader2
                            className={`${PODCAST_EPISODE_ACTION_ICON_CLASS} animate-spin`}
                          />
                        ) : (
                          <Trash2
                            className={PODCAST_EPISODE_ACTION_ICON_CLASS}
                          />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Progress bar (thin line at the bottom of the card) */}
                  {!isFinished && progressPercent > 0 && (
                    <div className="absolute bottom-0 left-0 right-0 h-1 bg-surface-raised rounded-b-2xl overflow-hidden">
                      <div
                        className="h-full bg-action-primary-bg shadow-[0_0_8px_rgba(var(--color-action-primary-bg-rgb),0.5)] transition-all duration-300"
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>
                  )}
                </EpisodeSwipeCard>
              );
            })}
          </div>
        )}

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
          feed={playlistDialogItem?.feed ?? null}
        />
      </div>
    </PodcastLayout>
  );
}
