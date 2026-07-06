import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Virtuoso } from "react-virtuoso";
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Heart,
  ListPlus,
  Loader2,
  MinusCircle,
} from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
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
import * as podcastApi from "../../api/podcast";
import {
  getPodcastFavorites,
  removePodcastFavoriteEpisode,
} from "../../utils/podcastFavorites";
import { usePodcast } from "../../context/PodcastContext";
import { useGlobalState } from "../../context/GlobalContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { Dialog, DialogButton, useToast } from "../../components/ui";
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
import {
  cacheDesktopLocalPodcastEpisode,
  getLocalPodcastEpisodesBatch,
} from "../../utils/podcastLocalAdapter";
import {
  assertPodcastLocalTranscriptionCanPersist,
  resumePendingPodcastLocalTranscriptionJobs,
  runPodcastLocalTranscriptionFlow,
} from "./runPodcastLocalTranscriptionFlow";
import {
  forgetDesktopLocalTranscriptionJob,
  mapActiveTranscriptionJobsToTranscriptStatus,
  resolveLocalOnlyTranscriptStatus,
  rememberDesktopLocalTranscriptionJob,
} from "./podcastTranscriptionJobs";
import {
  createTranscriptActionController,
  type TranscriptConfirmRequest,
} from "./transcriptActionBehavior";
import { resolveEpisodeProgressSnapshot } from "./podcastFeedProgressFilter";
import { getErrorMessage } from "./podcastFeedFormat";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import {
  buildPodcastFavoriteRows,
  type PodcastFavoriteListRow,
  type PodcastFavoriteSortMode,
} from "./podcastFavoritesRows";

interface FavoriteItem {
  episode: {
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
    position_seconds?: number;
    progress_percent?: number | null;
    file_size?: number;
    is_finished?: boolean;
    transcript_status?: string;
  };
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
    artwork?: {
      thumbnail_url?: string | null;
      image_url?: string | null;
      version?: string | null;
    } | null;
  };
  favorited_at?: string;
}

interface ConfirmAction {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  isDanger: boolean;
  onConfirm: () => Promise<void> | void;
}

type FavoriteSortMode = PodcastFavoriteSortMode;

type FavoriteChannelGroup = {
  feed: FavoriteItem["feed"];
  items: FavoriteItem[];
  latestFavoritedAt: number;
};

type FavoriteListRow = PodcastFavoriteListRow<FavoriteItem, FavoriteItem["feed"]>;

function formatDate(value?: string | null) {
  if (!value) return "";
  return new Date(value).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

const PodcastFavoriteSortControls = memo(function PodcastFavoriteSortControls({
  selectedSortMode,
  onSortModeChange,
}: {
  selectedSortMode: FavoriteSortMode;
  onSortModeChange: (mode: FavoriteSortMode) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => onSortModeChange("favorite-time")}
        aria-pressed={selectedSortMode === "favorite-time"}
        className={`px-3 py-1.5 rounded-lg border text-xs transition ${
          selectedSortMode === "favorite-time"
            ? "border-action-primary-bg/50 text-action-primary-bg bg-action-primary-bg/10"
            : "border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised"
        }`}
      >
        By favorite time
      </button>
      <button
        type="button"
        onClick={() => onSortModeChange("channel-grouped")}
        aria-pressed={selectedSortMode === "channel-grouped"}
        className={`px-3 py-1.5 rounded-lg border text-xs transition ${
          selectedSortMode === "channel-grouped"
            ? "border-action-primary-bg/50 text-action-primary-bg bg-action-primary-bg/10"
            : "border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised"
        }`}
      >
        Group by channel
      </button>
    </div>
  );
});

const PodcastFavoriteList = memo(function PodcastFavoriteList({
  renderSortMode,
  favoritesByTime,
  favoritesGroupedByChannel,
  renderFavoriteEpisodeCard,
  collapsedFeedIds,
  onToggleFeedCollapsed,
}: {
  renderSortMode: FavoriteSortMode;
  favoritesByTime: FavoriteItem[];
  favoritesGroupedByChannel: FavoriteChannelGroup[];
  renderFavoriteEpisodeCard: (
    item: FavoriteItem,
    showFeedTitle: boolean,
  ) => ReactNode;
  collapsedFeedIds: ReadonlySet<number>;
  onToggleFeedCollapsed: (feedId: number) => void;
}) {
  const rows = useMemo<FavoriteListRow[]>(() => {
    return buildPodcastFavoriteRows({
      renderSortMode,
      favoritesByTime,
      favoritesGroupedByChannel,
      collapsedFeedIds,
    });
  }, [
    collapsedFeedIds,
    favoritesByTime,
    favoritesGroupedByChannel,
    renderSortMode,
  ]);

  return (
    <div className="min-h-[360px] flex-1 overflow-hidden rounded-xl">
      <Virtuoso
        className="h-full overflow-y-auto overflow-x-hidden overscroll-y-contain custom-scrollbar"
        data={rows}
        computeItemKey={(_, row) =>
          row.type === "group"
            ? `group:${row.feed.id}`
            : `episode:${row.item.episode.id}`
        }
        defaultItemHeight={92}
        overscan={{ main: 560, reverse: 280 }}
        increaseViewportBy={{ top: 320, bottom: 560 }}
        itemContent={(_, row) => {
          if (row.type === "group") {
            return (
              <div className="min-h-12 pb-3 bg-surface-canvas">
                <button
                  type="button"
                  onClick={() => onToggleFeedCollapsed(row.feed.id)}
                  aria-expanded={!row.isCollapsed}
                  className="w-full rounded-xl border border-border bg-surface-card/95 px-4 py-3 text-sm text-text-primary flex items-center justify-between gap-3 text-left hover:bg-surface-raised transition"
                >
                  <span className="min-w-0 flex items-center gap-2">
                    {row.isCollapsed ? (
                      <ChevronRight className="h-4 w-4 shrink-0 text-text-secondary" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-text-secondary" />
                    )}
                    <span className="truncate">{row.feed.title}</span>
                  </span>
                  <span className="text-xs text-text-secondary shrink-0">
                    {row.itemCount} favorites
                  </span>
                </button>
              </div>
            );
          }

          return (
            <div className="min-h-20 pb-3">
              {renderFavoriteEpisodeCard(row.item, row.showFeedTitle)}
            </div>
          );
        }}
      />
    </div>
  );
});

export default function PodcastFavoritesView() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = isDesktopRuntime();
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const localOnlyMode =
    desktopRuntime && desktopRuntimeState?.desktopRuntimeMode === "local-only";
  const {
    playEpisode,
    currentEpisode,
    isPlaying,
    finishedEpisodes,
    startDownload,
    cancelDownload,
    removeDownload,
    downloadState,
    offlineEpisodes,
  } = usePodcast();
  const [items, setItems] = useState<FavoriteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const hasFetchedOnce = useRef(false);
  const [removing, setRemoving] = useState<Record<number, boolean>>({});
  const [transcriptStatus, setTranscriptStatus] = useState<
    Record<number, string>
  >({});
  const [playlistDialogEpisode, setPlaylistDialogEpisode] = useState<
    FavoriteItem["episode"] | null
  >(null);
  const [swipedEpisodeId, setSwipedEpisodeId] = useState<
    number | string | null
  >(null);
  const [showSwipeHint, setShowSwipeHint] = useState(shouldShowSwipeHint);
  const [showTranscriptActionHint, setShowTranscriptActionHint] = useState(
    shouldShowTranscriptLongPressHint,
  );
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const [selectedSortMode, setSelectedSortMode] =
    useState<FavoriteSortMode>("favorite-time");
  const [renderSortMode, setRenderSortMode] =
    useState<FavoriteSortMode>("favorite-time");
  const [collapsedFeedIds, setCollapsedFeedIds] = useState<Set<number>>(
    () => new Set(),
  );
  const sortModeSwitchIdRef = useRef(0);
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
      items.find(
        (item) =>
          resolveEpisodeTranscriptStatus(
            item.episode.id,
            item.episode.transcript_status,
          ) === "completed",
      )?.episode.id ?? null,
    [items, resolveEpisodeTranscriptStatus],
  );
  const playlistDialogItem = useMemo(
    () =>
      playlistDialogEpisode
        ? items.find((item) => item.episode.id === playlistDialogEpisode.id)
        : null,
    [items, playlistDialogEpisode],
  );
  const dismissTranscriptActionHint = useCallback(() => {
    dismissTranscriptLongPressHint();
    setShowTranscriptActionHint(false);
  }, []);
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

  const favoritesByTime = useMemo(() => {
    return [...items].sort((a, b) => {
      const left = a.favorited_at ? Date.parse(a.favorited_at) : 0;
      const right = b.favorited_at ? Date.parse(b.favorited_at) : 0;
      return right - left;
    });
  }, [items]);

  const favoritesGroupedByChannel = useMemo(() => {
    const groups = new Map<number, FavoriteChannelGroup>();

    for (const item of favoritesByTime) {
      const feedId = item.feed.id;
      const favoritedAt = item.favorited_at ? Date.parse(item.favorited_at) : 0;
      const group = groups.get(feedId);
      if (!group) {
        groups.set(feedId, {
          feed: item.feed,
          items: [item],
          latestFavoritedAt: favoritedAt,
        });
        continue;
      }
      group.items.push(item);
      group.latestFavoritedAt = Math.max(group.latestFavoritedAt, favoritedAt);
    }

    return [...groups.values()].sort((a, b) => {
      if (b.latestFavoritedAt !== a.latestFavoritedAt) {
        return b.latestFavoritedAt - a.latestFavoritedAt;
      }
      return a.feed.title.localeCompare(b.feed.title);
    });
  }, [favoritesByTime]);

  const handleSortModeChange = useCallback(
    (nextMode: FavoriteSortMode) => {
      if (nextMode === selectedSortMode) return;

      const switchId = sortModeSwitchIdRef.current + 1;
      sortModeSwitchIdRef.current = switchId;
      setSelectedSortMode(nextMode);

      const applyMode = () => {
        if (sortModeSwitchIdRef.current !== switchId) return;
        startTransition(() => {
          setRenderSortMode(nextMode);
        });
      };

      if (typeof window === "undefined") {
        applyMode();
        return;
      }

      applyMode();
    },
    [selectedSortMode],
  );

  const handleToggleFeedCollapsed = useCallback((feedId: number) => {
    setCollapsedFeedIds((prev) => {
      const next = new Set(prev);
      if (next.has(feedId)) {
        next.delete(feedId);
      } else {
        next.add(feedId);
      }
      return next;
    });
  }, []);

  function buildMetaText(item: FavoriteItem) {
    const favoritedAt = formatDate(item.favorited_at);
    const publishedAt = formatDate(item.episode.published_at);
    if (favoritedAt && publishedAt) {
      return `Favorited ${favoritedAt} · Published ${publishedAt}`;
    }
    if (favoritedAt) {
      return `Favorited ${favoritedAt}`;
    }
    if (publishedAt) {
      return `Published ${publishedAt}`;
    }
    return "";
  }

  const loadFavorites = useCallback(async () => {
    try {
      // Only show full-page spinner on initial load.
      // Subsequent re-fetches (if any) update items silently to avoid flicker.
      if (!hasFetchedOnce.current) {
        setLoading(true);
      }
      const data = (await getPodcastFavorites(200, 0)) as FavoriteItem[];
      const nextData = localOnlyMode
        ? data.map((item) => ({
            ...item,
            episode: {
              ...item.episode,
              transcript_status: resolveLocalOnlyTranscriptStatus(
                item.episode.id,
                item.episode.transcript_status,
              ),
            },
          }))
        : data;
      setItems(nextData);
      if (!localOnlyMode && nextData.length > 0) {
        const jobs = await podcastApi.getPodcastTranscriptionJobsBatch(
          nextData.map((item) => item.episode.id),
        );
        setTranscriptStatus((prev) => ({
          ...prev,
          ...mapActiveTranscriptionJobsToTranscriptStatus(jobs),
        }));
      }
      hasFetchedOnce.current = true;
    } catch (error: unknown) {
      addToast("Failed to load favorites: " + getErrorMessage(error), "error");
    } finally {
      setLoading(false);
    }
  }, [addToast, localOnlyMode]);

  useEffect(() => {
    void loadFavorites();
  }, [loadFavorites]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    void resumePendingPodcastLocalTranscriptionJobs({
      onCompleted: (episodeId) => {
        setTranscriptStatus((prev) => ({ ...prev, [episodeId]: "completed" }));
        setItems((prev) =>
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
      onFailed: (episodeId) => {
        setTranscriptStatus((prev) => ({ ...prev, [episodeId]: "failed" }));
      },
    });
  }, [desktopRuntime, offlineEpisodes]);

  useEffect(() => {
    if (!showSwipeHint) return;
    const seen = localStorage.getItem("example-test-token-c6ef0c78d772");
    if (seen) {
      setShowSwipeHint(false);
    }
  }, [showSwipeHint]);

  const handleRemove = useCallback(
    async (episodeId: number) => {
      try {
        setRemoving((prev) => ({ ...prev, [episodeId]: true }));
        await removePodcastFavoriteEpisode(episodeId);
        setItems((prev) =>
          prev.filter((item) => item.episode.id !== episodeId),
        );
        addToast("Removed from favorites", "info");
      } catch (error: unknown) {
        addToast(
          "Failed to remove favorite: " + getErrorMessage(error),
          "error",
        );
      } finally {
        setRemoving((prev) => ({ ...prev, [episodeId]: false }));
      }
    },
    [addToast],
  );

  const handleDownloadClick = useCallback(
    async (item: FavoriteItem) => {
      const episodeId = item.episode.id;
      if (offlineEpisodes.has(episodeId)) {
        const removed = await removeDownload(episodeId, item.episode.audio_url);
        if (removed) {
          addToast("Download removed", "info");
        } else {
          addToast("Failed to remove download", "error");
        }
        setSwipedEpisodeId(null);
        return;
      }

      const state = downloadState[episodeId];
      if (state?.status === "downloading") {
        cancelDownload(episodeId);
        setSwipedEpisodeId(null);
        return;
      }

      void cacheDesktopLocalPodcastEpisode(item.episode, item.feed);
      await startDownload(item.episode);
      setSwipedEpisodeId(null);
    },
    [
      offlineEpisodes,
      removeDownload,
      downloadState,
      cancelDownload,
      startDownload,
      addToast,
    ],
  );

  const pollTranscriptStatus = useCallback(
    async (episodeId: number) => {
      const poll = async () => {
        try {
          const batch = localOnlyMode
            ? await getLocalPodcastEpisodesBatch([episodeId])
            : ((await podcastApi.getEpisodesBatch([episodeId])) as
                | Array<{ episode?: { transcript_status?: string } }>
                | undefined);
          const rawStatus = batch?.[0]?.episode?.transcript_status || "none";
          const status = localOnlyMode
            ? resolveLocalOnlyTranscriptStatus(episodeId, rawStatus)
            : rawStatus;
          setTranscriptStatus((prev) => ({ ...prev, [episodeId]: status }));
          if (status !== "pending" && status !== "processing") {
            clearRetranscribingEpisode(episodeId);
          }

          setItems((prev) =>
            prev.map((entry) =>
              entry.episode.id === episodeId
                ? {
                    ...entry,
                    episode: { ...entry.episode, transcript_status: status },
                  }
                : entry,
            ),
          );

          if (status === "completed") {
            addToast(
              "Transcript ready. Tap to enter intensive listening, press and hold to retranscribe.",
              "success",
            );
          } else if (status === "failed") {
            addToast("Transcription failed. Please retry.", "error");
          } else if (status === "pending" || status === "processing") {
            setTimeout(poll, 5000);
          }
        } catch {
          // Ignore polling errors; user can retry from action button.
        }
      };
      poll();
    },
    [addToast, clearRetranscribingEpisode, localOnlyMode],
  );

  const handleIntensiveListening = useCallback(
    async (episode: FavoriteItem["episode"], forceRestart = false) => {
      const item = items.find((entry) => entry.episode.id === episode.id);
      const feed = item?.feed;
      const status = resolveEpisodeTranscriptStatus(
        episode.id,
        episode.transcript_status,
      );

      if (status === "completed" && !forceRestart) {
        dismissTranscriptActionHint();
        navigate(`/player/podcast/${episode.id}`);
        setSwipedEpisodeId(null);
        return;
      }

      if (isTranscriptActiveStatus(status) && !forceRestart) {
        addToast("Transcription in progress", "info");
        return;
      }

      if (!desktopRuntime) {
        addToast(
          "Podcast transcript generation currently requires desktop local audio.",
          "info",
        );
        return;
      }

      let transcriptionJobId: string | null | undefined;
      try {
        await assertPodcastLocalTranscriptionCanPersist();
        if (forceRestart) {
          setRetranscribingEpisodeIds((prev) => ({
            ...prev,
            [episode.id]: true,
          }));
        } else {
          clearRetranscribingEpisode(episode.id);
        }
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "pending" }));
        void cacheDesktopLocalPodcastEpisode(
          { ...episode, transcript_status: "pending" },
          feed,
        );

        const transcriptionJob = await podcastApi.startPodcastTranscriptionJob(
          episode.id,
          { force: forceRestart, executor: "desktop_local" },
        );
        transcriptionJobId = transcriptionJob.job_id;
        rememberDesktopLocalTranscriptionJob(transcriptionJobId, {
          episodeId: episode.id,
        });

        await runPodcastLocalTranscriptionFlow({
          episodeId: episode.id,
          jobId: transcriptionJobId,
          needsDownload: !offlineEpisodes.has(episode.id),
          ensureDownloaded: async () => {
            void cacheDesktopLocalPodcastEpisode(episode, feed);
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
        void cacheDesktopLocalPodcastEpisode(
          { ...episode, transcript_status: "completed" },
          feed,
        );
        setItems((prev) =>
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
          forceRestart ? "Transcript regenerated." : "Transcript ready.",
          "success",
        );
      } catch (error: unknown) {
        forgetDesktopLocalTranscriptionJob(transcriptionJobId);
        clearRetranscribingEpisode(episode.id);
        setTranscriptStatus((prev) => ({ ...prev, [episode.id]: "failed" }));
        void cacheDesktopLocalPodcastEpisode(
          { ...episode, transcript_status: "failed" },
          feed,
        );
        addToast(getErrorMessage(error), "error");
      }
    },
    [
      navigate,
      addToast,
      clearRetranscribingEpisode,
      desktopRuntime,
      dismissTranscriptActionHint,
      items,
      offlineEpisodes,
      resolveEpisodeTranscriptStatus,
      settings.transcriptionRemoteUrl,
      startDownload,
      pollTranscriptStatus,
    ],
  );

  const createTranscriptPressHandlers = useCallback(
    (
      episode: FavoriteItem["episode"],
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

  const renderIntensiveListeningButton = useCallback(
    (episode: FavoriteItem["episode"]): ReactNode => {
      const status = resolveEpisodeTranscriptStatus(
        episode.id,
        episode.transcript_status,
      );
      const desktopButtonClass = getTranscriptDesktopButtonClass(status);
      const pressHandlers = createTranscriptPressHandlers(episode, status);

      return (
        <button
          onClick={pressHandlers.onClick}
          onPointerDown={pressHandlers.onPointerDown}
          onPointerUp={pressHandlers.onPointerUp}
          onPointerLeave={pressHandlers.onPointerLeave}
          onPointerCancel={pressHandlers.onPointerCancel}
          className={`flex-shrink-0 p-3 rounded-xl transition-colors border border-transparent ${desktopButtonClass}`}
          title={
            status === "none"
              ? "Generate transcript"
              : getTranscriptActionMeta(status).title
          }
        >
          {shouldRenderTranscriptSpinner(status) ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            <BookOpen className="w-5 h-5" />
          )}
        </button>
      );
    },
    [createTranscriptPressHandlers, resolveEpisodeTranscriptStatus],
  );

  const renderDownloadButton = useCallback(
    (item: FavoriteItem): ReactNode => {
      const episode = item.episode;
      const state = downloadState[episode.id] || {
        status: "idle",
        progress: 0,
      };
      const isOffline = offlineEpisodes.has(episode.id);

      if (state.status === "downloading") {
        return (
          <button
            onClick={(e: MouseEvent<HTMLButtonElement>) => {
              e.stopPropagation();
              cancelDownload(episode.id);
            }}
            className="flex-shrink-0 p-3 text-action-primary-bg hover:bg-action-primary-bg/10 rounded-xl transition-colors border border-transparent hover:border-action-primary-bg/30"
            title="Cancel download"
          >
            <Loader2 className="w-5 h-5 animate-spin" />
          </button>
        );
      }

      if (state.status === "error") {
        return (
          <button
            onClick={(e: MouseEvent<HTMLButtonElement>) => {
              e.stopPropagation();
              void handleDownloadClick(item);
            }}
            className="flex-shrink-0 p-3 text-status-error-fg hover:bg-status-error-fg/10 rounded-xl transition-colors border border-transparent hover:border-status-error-fg/30"
            title={state.error || "Download failed. Click to retry."}
          >
            <AlertCircle className="w-5 h-5" />
          </button>
        );
      }

      if (isOffline || state.status === "done") {
        return (
          <button
            onClick={(e: MouseEvent<HTMLButtonElement>) => {
              e.stopPropagation();
              void handleDownloadClick(item);
            }}
            className="flex-shrink-0 p-3 text-status-success-fg hover:bg-status-success-fg/10 rounded-xl transition-colors border border-transparent hover:border-status-success-fg/30"
            title="Downloaded. Click to remove."
          >
            <CheckCircle2 className="w-5 h-5" />
          </button>
        );
      }

      return (
        <button
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            void handleDownloadClick(item);
          }}
          className="flex-shrink-0 p-3 text-text-muted hover:text-action-primary-bg hover:bg-action-primary-bg/10 rounded-xl transition-colors border border-transparent hover:border-action-primary-bg/20"
          title="Download for offline"
        >
          <Download className="w-5 h-5" />
        </button>
      );
    },
    [cancelDownload, downloadState, handleDownloadClick, offlineEpisodes],
  );

  const handleExpandedChange = useCallback(
    (id: number | string | null) => {
      setSwipedEpisodeId(id);
      if (id !== null && showSwipeHint) {
        setShowSwipeHint(false);
      }
    },
    [showSwipeHint],
  );

  const renderFavoriteEpisodeCard = useCallback(
    (item: FavoriteItem, showFeedTitle: boolean) => {
      const episode = item.episode;
      const isCurrent = currentEpisode?.id === episode.id;
      const isCurrentAndPlaying = isCurrent && isPlaying;
      const coverImageUrl =
        resolveListCoverImageUrl(episode) ||
        resolveListCoverImageUrl(item.feed);

      const { position, progressPercent, isFinished } =
        resolveEpisodeProgressSnapshot({
          episode,
          isCurrentEpisode: false,
          currentTime: 0,
          duration: 0,
          localState: undefined,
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
      const mobileTranscriptPressHandlers = createTranscriptPressHandlers(
        episode,
        episodeTranscriptStatus,
        { closeSwipeRail: true },
      );

      const mobileActions: SwipeAction[] = [
        {
          icon: <Heart className="w-4 h-4" fill="currentColor" />,
          onClick: () => void handleRemove(episode.id),
          disabled: removing[episode.id],
          className:
            "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25 border",
          title: "Remove favorite",
        },
        {
          icon: <ListPlus className="w-4 h-4" />,
          onClick: () => {
            setPlaylistDialogEpisode(episode);
            setSwipedEpisodeId(null);
          },
          className:
            "text-text-secondary bg-surface-raised border-border border",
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
          onPointerCancel: mobileTranscriptPressHandlers.onPointerCancel,
          disabled: isDownloading,
          className: `${
            isDownloading
              ? "text-text-muted/50 bg-surface-raised border-border/70"
              : transcriptActionMeta.className
          } border`,
          title:
            episodeTranscriptStatus === "none"
              ? "Generate transcript"
              : transcriptActionMeta.title,
        },
        {
          icon: isDownloading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : offlineEpisodes.has(episode.id) ? (
            <CheckCircle2 className="w-4 h-4" />
          ) : isError ? (
            <AlertCircle className="w-4 h-4" />
          ) : (
            <Download className="w-4 h-4" />
          ),
          onClick: () => void handleDownloadClick(item),
          disabled: false,
          className: `${
            isError
              ? "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25"
              : isDownloading || offlineEpisodes.has(episode.id)
                ? "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25"
                : "text-text-muted bg-surface-raised border-border"
          } border`,
          title: offlineEpisodes.has(episode.id)
            ? "Downloaded. Click to remove."
            : isDownloading
              ? "Downloading..."
              : isError
                ? "Download failed. Click to retry."
                : "Download for offline",
        },
      ];

      return (
        <div key={episode.id}>
          <EpisodeSwipeCard
            episodeId={episode.id}
            actions={mobileActions}
            expandedId={swipedEpisodeId}
            onExpandedChange={handleExpandedChange}
            showSwipeHint={showSwipeHint}
            className={`${
              isCurrent
                ? "bg-action-primary-bg/10 border-action-primary-bg/30"
                : isFinished
                  ? "bg-surface-raised/70 border-border/60 opacity-60 hover:opacity-100"
                  : "bg-surface-card/95 backdrop-blur-sm border-border"
            } border`}
          >
            <div className="flex items-start sm:items-center gap-2.5 sm:gap-4 p-3 sm:p-4">
              <PodcastCoverPlayButton
                imageUrl={coverImageUrl}
                isCurrent={isCurrent}
                isPlaying={isCurrentAndPlaying}
                isFinished={isFinished}
                onClick={() => playEpisode(episode, item.feed, null)}
                sizeClassName="w-12 h-12 sm:w-14 sm:h-14"
                iconClassName="w-4 h-4"
                fallbackIconClassName="w-5 h-5"
              />

              <div className="flex-1 min-w-0 py-1">
                <p
                  className={`text-sm font-medium line-clamp-2 leading-snug transition-colors ${
                    isCurrent
                      ? "text-action-primary-bg"
                      : isFinished
                        ? "text-text-muted line-through decoration-status-success-fg/40"
                        : "text-text-primary"
                  }`}
                >
                  {episode.title}
                </p>
                {showFeedTitle && (
                  <p className="text-text-secondary text-xs truncate mt-0.5">
                    {item.feed.title}
                  </p>
                )}
                <p className="text-text-muted text-[11px] mt-1 flex items-center gap-2 flex-wrap">
                  <span>{buildMetaText(item)}</span>
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border ${transcriptBadgeMeta.className}`}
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
                      <span className="inline-flex items-center rounded-md border border-action-primary-bg/20 bg-action-primary-bg/10 px-2 py-0.5 text-[10px] font-medium normal-case tracking-normal text-action-primary-bg">
                        Tap to open. Press and hold to retranscribe.
                      </span>
                    )}
                  {!isFinished && position > 0 && (
                    <span className="text-action-primary-bg font-mono">
                      {progressPercent}% COMPLETE
                    </span>
                  )}
                </p>
              </div>

              {isCurrent && (
                <span className="hidden md:inline-flex px-2 py-1 rounded-md text-[10px] font-mono text-action-primary-bg border border-action-primary-bg/30 bg-action-primary-bg/10">
                  <Check className="w-3 h-3 inline mr-1" />
                  NOW
                </span>
              )}

              <div className="hidden sm:flex items-center gap-1.5">
                <button
                  onClick={(e: MouseEvent<HTMLButtonElement>) => {
                    e.stopPropagation();
                    void handleRemove(episode.id);
                  }}
                  disabled={removing[episode.id]}
                  className="flex-shrink-0 p-3 rounded-xl text-status-error-fg hover:bg-status-error-fg/10 transition-colors border border-transparent hover:border-status-error-fg/30 disabled:opacity-50"
                  title="Remove favorite"
                >
                  {removing[episode.id] ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <Heart className="w-5 h-5" fill="currentColor" />
                  )}
                </button>

                <button
                  onClick={(e: MouseEvent<HTMLButtonElement>) => {
                    e.stopPropagation();
                    setPlaylistDialogEpisode(episode);
                  }}
                  className="flex-shrink-0 p-3 text-text-muted hover:text-action-primary-bg hover:bg-action-primary-bg/10 rounded-xl transition-colors border border-transparent hover:border-action-primary-bg/20"
                  title="Add to playlist"
                >
                  <ListPlus className="w-5 h-5" />
                </button>

                {renderIntensiveListeningButton(episode)}
                {renderDownloadButton(item)}
              </div>
            </div>
          </EpisodeSwipeCard>
        </div>
      );
    },
    [
      createTranscriptPressHandlers,
      currentEpisode?.id,
      downloadState,
      finishedEpisodes,
      handleDownloadClick,
      handleExpandedChange,
      handleRemove,
      isPlaying,
      offlineEpisodes,
      playEpisode,
      removing,
      renderDownloadButton,
      renderIntensiveListeningButton,
      resolveEpisodeTranscriptStatus,
      showSwipeHint,
      showTranscriptActionHint,
      swipedEpisodeId,
      transcriptHintEpisodeId,
    ],
  );

  return (
    <PodcastLayout title="Favorites" scrollMode="contained">
      {loading ? (
        <div className="flex items-center justify-center h-64">
          <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
        </div>
      ) : items.length === 0 ? (
        <div className="text-center py-16 space-y-4">
          <Heart className="w-12 h-12 text-text-muted mx-auto" />
          <h3 className="text-lg text-text-primary">
            No favorite episodes yet
          </h3>
          <p className="text-text-secondary text-sm">
            Open a podcast feed and tap the heart icon on episodes.
          </p>
          <button
            onClick={() => navigate("/podcast")}
            className="px-5 py-2 rounded-lg border border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised"
          >
            Go to Library
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <PodcastFavoriteSortControls
            selectedSortMode={selectedSortMode}
            onSortModeChange={handleSortModeChange}
          />

          <PodcastFavoriteList
            renderSortMode={renderSortMode}
            favoritesByTime={favoritesByTime}
            favoritesGroupedByChannel={favoritesGroupedByChannel}
            renderFavoriteEpisodeCard={renderFavoriteEpisodeCard}
            collapsedFeedIds={collapsedFeedIds}
            onToggleFeedCollapsed={handleToggleFeedCollapsed}
          />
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
        episode={playlistDialogEpisode}
        feed={playlistDialogItem?.feed ?? null}
      />
    </PodcastLayout>
  );
}
