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
import { authService } from "@lumoralingo/api";
import { subscribePodcastLists } from "@lumoralingo/shared/local-data";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { useNavigate } from "react-router-dom";
import { Virtuoso } from "react-virtuoso";
import {
  AlertCircle,
  BookOpen,
  CheckCheck,
  ChevronDown,
  Download,
  Heart,
  ListPlus,
  Loader2,
} from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import "../../components/ui/navigationEntrance.css";
import { PodcastDownloadedButton } from "../../components/podcast/PodcastDownloadedButton";
import { getTerminalDownloadMessage } from "./podcastDownloadPresentation";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import PlaylistPickerDialog from "../../components/podcast/PlaylistPickerDialog";
import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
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
import { createTranscriptLongPressController } from "../../components/podcast/useTranscriptLongPress";
import * as podcastApi from "../../api/podcast";
import { getWebClientCache } from "../../lib/webClientCache";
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
  isTranscriptActiveStatus,
  resolveTranscriptVisualState,
  shouldRenderTranscriptSpinner,
  type TranscriptVisualState,
} from "../../components/podcast/transcriptStatus";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { cacheDesktopLocalPodcastEpisode } from "../../utils/podcastLocalAdapter";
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
import { resolveEpisodeProgressSnapshot } from "./podcastFeedProgressFilter";
import { getErrorMessage } from "./podcastFeedFormat";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import {
  buildPodcastFavoriteRows,
  type PodcastFavoriteListRow,
  type PodcastFavoriteSortMode,
} from "./podcastFavoritesRows";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";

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

type FavoriteListRow = PodcastFavoriteListRow<
  FavoriteItem,
  FavoriteItem["feed"]
>;

const PodcastFavoriteSortControls = memo(function PodcastFavoriteSortControls({
  selectedSortMode,
  onSortModeChange,
}: {
  selectedSortMode: FavoriteSortMode;
  onSortModeChange: (mode: FavoriteSortMode) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => onSortModeChange("favorite-time")}
        aria-pressed={selectedSortMode === "favorite-time"}
        className={`px-3 py-1.5 rounded-lg border text-xs transition ${
          selectedSortMode === "favorite-time"
            ? "border-transparent text-action-primary-bg bg-action-primary-bg/10"
            : "border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover"
        }`}
      >
        {t("podcast:favorites.sortByTime")}
      </button>
      <button
        type="button"
        onClick={() => onSortModeChange("channel-grouped")}
        aria-pressed={selectedSortMode === "channel-grouped"}
        className={`px-3 py-1.5 rounded-lg border text-xs transition ${
          selectedSortMode === "channel-grouped"
            ? "border-transparent text-action-primary-bg bg-action-primary-bg/10"
            : "border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover"
        }`}
      >
        {t("podcast:favorites.groupByChannel")}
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
  const { formatter, t } = useI18n();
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
    <div
      className="min-h-[360px] flex-1 overflow-hidden rounded-xl"
      data-testid="podcast-favorites-list"
    >
      <Virtuoso
        className="h-full overflow-y-auto overflow-x-hidden overscroll-y-contain custom-scrollbar"
        data={rows}
        computeItemKey={(_, row) =>
          row.type === "group"
            ? `group:${row.feed.id}`
            : `episode:${row.item.episode.id}`
        }
        defaultItemHeight={96}
        overscan={{ main: 560, reverse: 280 }}
        increaseViewportBy={{ top: 320, bottom: 560 }}
        itemContent={(_, row) => {
          if (row.type === "group") {
            return (
              <div className="min-h-12 bg-surface-canvas pb-2">
                <button
                  type="button"
                  onClick={() => onToggleFeedCollapsed(row.feed.id)}
                  aria-expanded={!row.isCollapsed}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-canvas/40 px-4 py-2.5 text-start text-sm text-text-primary transition hover:border-border hover:bg-surface-raisedHover/60"
                >
                  <span className="min-w-0 flex items-center gap-2">
                    {row.isCollapsed ? (
                      <ForwardChevronIcon className="h-4 w-4 shrink-0 text-text-secondary" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-text-secondary" />
                    )}
                    <span className="truncate">{row.feed.title}</span>
                  </span>
                  <span className="text-xs text-text-secondary shrink-0">
                    {t("podcast:counts.favorite", {
                      count: row.itemCount,
                      formattedCount: formatter.formatNumber(row.itemCount),
                    })}
                  </span>
                </button>
              </div>
            );
          }

          return (
            <div className="min-h-20 pb-2">
              {renderFavoriteEpisodeCard(row.item, row.showFeedTitle)}
            </div>
          );
        }}
      />
    </div>
  );
});

export default function PodcastFavoritesView() {
  const pageActive = useRef(false);
  useEffect(() => {
    pageActive.current = true;
    return () => {
      pageActive.current = false;
    };
  }, []);
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { formatMessage, formatter, t } = useI18n();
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
  const showLoading = useDelayedLoading(loading);
  const [loadError, setLoadError] = useState<string | null>(null);
  const hasFetchedOnce = useRef(false);
  const loadSequence = useRef(0);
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
  const playlistDialogItem = useMemo(
    () =>
      playlistDialogEpisode
        ? items.find((item) => item.episode.id === playlistDialogEpisode.id)
        : null,
    [items, playlistDialogEpisode],
  );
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
      return formatter.compare(a.feed.title, b.feed.title);
    });
  }, [favoritesByTime, formatter]);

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

  const buildMetaText = useCallback(
    (item: FavoriteItem) => {
      const formatDate = (value?: string | null) =>
        value
          ? formatter.formatInstant(value, {
              year: "numeric",
              month: "short",
              day: "numeric",
            })
          : "";
      const favoritedAt = formatDate(item.favorited_at);
      const publishedAt = formatDate(item.episode.published_at);
      const favorited = favoritedAt
        ? t("podcast:favorites.favoritedOn", { date: favoritedAt })
        : "";
      const published = publishedAt
        ? t("podcast:favorites.publishedOn", { date: publishedAt })
        : "";
      if (favorited && published) {
        return t("podcast:favorites.favoritedAndPublished", {
          favorited,
          published,
        });
      }
      return favorited || published;
    },
    [formatter, t],
  );

  const loadFavorites = useCallback(async () => {
    const sequence = ++loadSequence.current;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      sequence === loadSequence.current && runtimeCurrent();
    setLoadError(null);
    try {
      // Only show full-page spinner on initial load.
      // Subsequent re-fetches (if any) update items silently to avoid flicker.
      if (!hasFetchedOnce.current) {
        setLoading(true);
      }
      const data = (await getPodcastFavorites(200, 0)) as FavoriteItem[];
      if (!isCurrent()) return;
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
      hasFetchedOnce.current = true;
      // Jobs are live decoration, not a prerequisite for displaying saved rows.
      if (!localOnlyMode && nextData.length > 0) {
        void podcastApi
          .getPodcastTranscriptionJobsBatch(
            nextData.map((item) => item.episode.id),
          )
          .then((jobs) => {
            if (!isCurrent()) return;
            setTranscriptStatus((prev) => ({
              ...prev,
              ...mapActiveTranscriptionJobsToTranscriptStatus(jobs),
            }));
          })
          .catch((error: unknown) => {
            if (isCurrent())
              reportWebActionFailure(error, {
                operation: "podcast.favorites.jobs.load",
                severity: "warning",
              });
          });
      }
    } catch (error: unknown) {
      if (!isCurrent()) return;
      setLoadError(
        getErrorMessage(
          error,
          describeMessage("podcast:favorites.unavailableMessage"),
          "podcast.favorites.load",
        ),
      );
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [localOnlyMode]);

  useEffect(() => {
    void loadFavorites();
    const unsubscribe = subscribePodcastLists(
      () => void loadFavorites(),
      () => {
        loadSequence.current++;
        setItems([]);
        setTranscriptStatus({});
        setRetranscribingEpisodeIds({});
        hasFetchedOnce.current = false;
      },
    );
    const cache = getWebClientCache();
    const unsubscribeCatalogue =
      desktopRuntime && !localOnlyMode
        ? cache.subscribe((change) => {
            if (
              change.kind === "invalidate" &&
              change.mode === "refresh" &&
              change.domains?.includes("podcast-catalog") &&
              change.scope === cache.getScope()
            )
              void loadFavorites();
          })
        : undefined;
    return () => {
      unsubscribe();
      unsubscribeCatalogue?.();
      loadSequence.current++;
    };
  }, [desktopRuntime, loadFavorites, localOnlyMode]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    const isRuntimeCurrent = authService.captureRuntimeGuard();
    void resumePendingPodcastLocalTranscriptionJobs({
      onCompleted: (episodeId) => {
        if (!pageActive.current || !isRuntimeCurrent()) return;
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
      onFailed: (episodeId, error) => {
        if (!pageActive.current || !isRuntimeCurrent()) return;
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
  }, [addToast, desktopRuntime, offlineEpisodes]);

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
        const item = items.find((entry) => entry.episode.id === episodeId);
        await removePodcastFavoriteEpisode(
          item?.episode || episodeId,
          item?.feed,
        );
        setItems((prev) =>
          prev.filter((item) => item.episode.id !== episodeId),
        );
        addToast(t("podcast:favorite.removed"), "info");
      } catch (error: unknown) {
        addToast(
          getErrorMessage(
            error,
            describeMessage("podcast:favorites.removeFailed"),
            "podcast.favorite.remove",
          ),
          "error",
        );
      } finally {
        setRemoving((prev) => ({ ...prev, [episodeId]: false }));
      }
    },
    [addToast, items, t],
  );

  const handleDownloadClick = useCallback(
    async (item: FavoriteItem) => {
      const episodeId = item.episode.id;
      if (offlineEpisodes.has(episodeId)) {
        const removed = await removeDownload(episodeId, item.episode.audio_url);
        if (removed) {
          addToast(t("podcast:feed.download.removed"), "info");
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
      t,
    ],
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
        navigate(`/player/podcast/${episode.id}`);
        setSwipedEpisodeId(null);
        return;
      }

      if (isTranscriptActiveStatus(status) && !forceRestart) {
        addToast(t("podcast:transcription.inProgressTitle"), "info");
        return;
      }

      if (!desktopRuntime) {
        addToast(t("podcast:feed.transcript.desktopRequired"), "info");
        return;
      }

      const isRuntimeCurrent = authService.captureRuntimeGuard();
      const isSurfaceCurrent = () => pageActive.current && isRuntimeCurrent();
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
          t(
            forceRestart
              ? "podcast:feed.transcript.regeneratedToast"
              : "podcast:feed.transcript.readyToast",
          ),
          "success",
        );
      } catch (error: unknown) {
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
            error,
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
      items,
      localOnlyMode,
      offlineEpisodes,
      resolveEpisodeTranscriptStatus,
      settings.transcriptionRemoteUrl,
      startDownload,
      t,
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

  const renderIntensiveListeningButton = useCallback(
    (episode: FavoriteItem["episode"]): ReactNode => {
      const status = resolveEpisodeTranscriptStatus(
        episode.id,
        episode.transcript_status,
      );
      const desktopButtonClass = getTranscriptDesktopButtonClass(status);
      const pressHandlers = createTranscriptPressHandlers(episode, status);
      const actionTitle =
        status === "none"
          ? t("podcast:feed.transcript.generate")
          : formatMessage(getTranscriptActionMeta(status).title);

      return (
        <button
          aria-label={actionTitle}
          onClick={pressHandlers.onClick}
          onPointerDown={pressHandlers.onPointerDown}
          onPointerUp={pressHandlers.onPointerUp}
          onPointerLeave={pressHandlers.onPointerLeave}
          onPointerCancel={pressHandlers.onPointerCancel}
          className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} ${desktopButtonClass}`}
          title={actionTitle}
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
    },
    [
      createTranscriptPressHandlers,
      resolveEpisodeTranscriptStatus,
      formatMessage,
      t,
    ],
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
            className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-action-primary-bg hover:border-action-primary-bg/30 hover:bg-action-primary-bg/10`}
            title={t("podcast:feed.download.cancel")}
          >
            <Loader2
              className={`${PODCAST_EPISODE_ACTION_ICON_CLASS} animate-spin`}
            />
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
            onClick={() => void handleDownloadClick(item)}
          />
        );
      }

      return (
        <button
          onClick={(e: MouseEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            void handleDownloadClick(item);
          }}
          className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-action-primary-bg/20 hover:bg-action-primary-bg/10 hover:text-action-primary-bg`}
          title={t("podcast:feed.download.offline")}
        >
          <Download className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
        </button>
      );
    },
    [cancelDownload, downloadState, handleDownloadClick, offlineEpisodes, t],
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
      const transferPercent =
        isDownloading && Number.isFinite(dState.progress) && dState.progress > 0
          ? Math.min(100, dState.progress)
          : undefined;
      const transferLabel = !isDownloading
        ? null
        : transferPercent === undefined
          ? t("podcast:feed.download.downloading")
          : t("podcast:feed.episodeState.downloading", {
              progress: formatter.formatNumber(transferPercent / 100, {
                style: "percent",
                maximumFractionDigits: 0,
              }),
            });
      const isError = dState?.status === "error";
      const terminalDownloadMessage = getTerminalDownloadMessage(dState);
      const episodeTranscriptStatus = resolveEpisodeTranscriptStatus(
        episode.id,
        episode.transcript_status,
      );
      const transcriptActionMeta = getTranscriptActionMeta(
        episodeTranscriptStatus,
      );
      const transcriptActionIconKind = getTranscriptActionIconKind(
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
          title: t("podcast:actions.removeFromFavorites"),
        },
        {
          icon: <ListPlus className="w-4 h-4" />,
          onClick: () => {
            setPlaylistDialogEpisode(episode);
            setSwipedEpisodeId(null);
          },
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
          onPointerCancel: mobileTranscriptPressHandlers.onPointerCancel,
          disabled: isDownloading,
          className: `${
            isDownloading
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
          ) : offlineEpisodes.has(episode.id) ? (
            <CheckCheck className="h-[19px] w-[19px]" />
          ) : isError ? (
            <AlertCircle className="w-4 h-4" />
          ) : (
            <Download className="w-4 h-4" />
          ),
          onClick: () => void handleDownloadClick(item),
          show: terminalDownloadMessage === null,
          disabled: false,
          className: `${
            isError
              ? "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25"
              : isDownloading || offlineEpisodes.has(episode.id)
                ? "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25"
                : "text-text-muted bg-surface-raised border-border"
          } border`,
          title: t(
            offlineEpisodes.has(episode.id)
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
        <div key={episode.id}>
          <EpisodeSwipeCard
            episodeId={episode.id}
            actions={mobileActions}
            expandedId={swipedEpisodeId}
            onExpandedChange={handleExpandedChange}
            showSwipeHint={showSwipeHint}
            className={`${
              isCurrent
                ? PODCAST_EPISODE_CURRENT_CARD_CLASS
                : isFinished
                  ? PODCAST_EPISODE_FINISHED_CARD_CLASS
                  : PODCAST_EPISODE_IDLE_CARD_CLASS
            } border sm:rounded-lg`}
          >
            <div className={PODCAST_EPISODE_ROW_CONTENT_CLASS}>
              <PodcastCoverPlayButton
                imageUrl={coverImageUrl}
                isCurrent={isCurrent}
                isPlaying={isCurrentAndPlaying}
                isFinished={isFinished}
                onClick={() =>
                  playEpisode(episode, item.feed, null, null, {
                    mode: "single",
                    sourceName: t("podcast:tabs.favorites"),
                    entryPoint: "favorites",
                    orderMode: "ordered",
                  })
                }
                sizeClassName={PODCAST_EPISODE_COVER_SIZE_CLASS}
                iconClassName={PODCAST_EPISODE_COVER_ICON_CLASS}
                fallbackIconClassName={
                  PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS
                }
              />

              <div className="min-w-0 flex-1 py-0.5">
                <p
                  className={`line-clamp-2 text-sm font-medium leading-snug transition-colors sm:text-base ${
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
                  {!isFinished && position > 0 && (
                    <span className="text-action-primary-bg font-mono">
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
                </p>
                {terminalDownloadMessage ? (
                  <p
                    role="status"
                    className="mt-1 text-[11px] leading-4 text-status-error-fg"
                  >
                    {t(terminalDownloadMessage)}
                  </p>
                ) : null}
                {transferLabel ? (
                  <div
                    role="progressbar"
                    aria-label={t("podcast:downloads.progress", {
                      title: episode.title,
                    })}
                    aria-valuenow={transferPercent}
                    aria-valuetext={transferLabel}
                    className="mt-1 text-[11px] leading-4 text-text-secondary"
                  >
                    {transferLabel}
                  </div>
                ) : null}
              </div>

              <div className="hidden items-center gap-1 sm:flex">
                <button
                  onClick={(e: MouseEvent<HTMLButtonElement>) => {
                    e.stopPropagation();
                    void handleRemove(episode.id);
                  }}
                  disabled={removing[episode.id]}
                  className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-status-error-fg hover:border-status-error-fg/30 hover:bg-status-error-fg/10 disabled:opacity-50`}
                  title={t("podcast:actions.removeFromFavorites")}
                >
                  {removing[episode.id] ? (
                    <Loader2
                      className={`${PODCAST_EPISODE_ACTION_ICON_CLASS} animate-spin`}
                    />
                  ) : (
                    <Heart
                      className={PODCAST_EPISODE_ACTION_ICON_CLASS}
                      fill="currentColor"
                    />
                  )}
                </button>

                <button
                  onClick={(e: MouseEvent<HTMLButtonElement>) => {
                    e.stopPropagation();
                    setPlaylistDialogEpisode(episode);
                  }}
                  className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-action-primary-bg/20 hover:bg-action-primary-bg/10 hover:text-action-primary-bg`}
                  title={t("podcast:actions.addEpisodeToPlaylist")}
                >
                  <ListPlus className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
                </button>

                {renderIntensiveListeningButton(episode)}
                {!terminalDownloadMessage && renderDownloadButton(item)}
              </div>
            </div>
          </EpisodeSwipeCard>
        </div>
      );
    },
    [
      buildMetaText,
      formatter,
      formatMessage,
      t,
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
      swipedEpisodeId,
    ],
  );

  useDetailedActivitySource({
    ownerId: "web:podcast-favorites",
    domain: "podcast",
    activity: "browsing",
    title: t("podcast:favorites.activityTitle"),
    data: {
      view: "favorites",
      loading,
      favoriteCount: items.length,
      sortMode: renderSortMode,
      collapsedFeedCount: collapsedFeedIds.size,
      visibleEpisodes: items.slice(0, 12).map((item) => ({
        id: item.episode.id,
        title: item.episode.title,
        feedId: item.feed.id,
        feedTitle: item.feed.title,
        positionSec: item.episode.position_seconds,
        durationSec: item.episode.duration_seconds,
        progressPercent: item.episode.progress_percent,
        finished: item.episode.is_finished,
        transcriptStatus: item.episode.transcript_status,
      })),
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
    <PodcastLayout title={t("podcast:tabs.favorites")} scrollMode="contained">
      {loadError && items.length > 0 ? (
        <section
          role="status"
          className="mb-4 rounded-2xl border border-status-warning-fg/30 bg-status-warning-fg/10 p-4 text-sm text-status-warning-fg"
        >
          <p>
            {t("podcast:favorites.currentListShown", {
              message: loadError,
            })}
          </p>
          <button
            type="button"
            onClick={() => void loadFavorites()}
            className="mt-2 rounded-lg border border-status-warning-fg/40 px-3 py-2 font-semibold hover:bg-status-warning-fg/10"
          >
            {t("common:actions.retry")}
          </button>
        </section>
      ) : null}
      {loading ? (
        <div
          role={showLoading ? "status" : undefined}
          aria-label={showLoading ? t("podcast:favorites.loading") : undefined}
          className="flex h-64 items-center justify-center"
        >
          {showLoading ? (
            <Loader2
              aria-hidden="true"
              className="h-8 w-8 animate-spin text-action-primary-bg"
            />
          ) : null}
        </div>
      ) : loadError && items.length === 0 ? (
        <section
          role="alert"
          className="navigation-content-entrance mx-auto max-w-xl rounded-2xl border border-status-error-fg/30 bg-status-error-fg/10 p-5 text-center text-status-error-fg"
        >
          <p>{loadError}</p>
          <button
            type="button"
            onClick={() => void loadFavorites()}
            className="mt-3 rounded-lg border border-status-error-fg/40 px-3 py-2 text-sm font-semibold hover:bg-status-error-fg/10"
          >
            {t("common:actions.retry")}
          </button>
        </section>
      ) : items.length === 0 ? (
        <div className="navigation-content-entrance text-center py-16 space-y-4">
          <Heart className="w-12 h-12 text-text-muted mx-auto" />
          <h3 className="text-lg text-text-primary">
            {t("podcast:favorites.empty")}
          </h3>
          <p className="text-text-secondary text-sm">
            {t("podcast:favorites.emptyMessage")}
          </p>
          <button
            onClick={() => navigate("/podcast")}
            className="px-5 py-2 rounded-lg border border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover"
          >
            {t("podcast:favorites.goToLibrary")}
          </button>
        </div>
      ) : (
        <div className="navigation-content-entrance flex min-h-0 flex-1 flex-col gap-3">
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
    </PodcastLayout>
  );
}
