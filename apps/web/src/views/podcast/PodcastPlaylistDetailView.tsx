import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import {
  readPodcastLibraryEpisodes,
  subscribePodcastLists,
} from "@lumoralingo/shared/local-data";
import { useNavigate, useParams } from "react-router-dom";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  type DragEndEvent,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, X } from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import {
  PODCAST_EPISODE_ACTION_BUTTON_CLASS,
  PODCAST_EPISODE_ACTION_ICON_CLASS,
  PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS,
  PODCAST_EPISODE_COVER_ICON_CLASS,
  PODCAST_EPISODE_COVER_SIZE_CLASS,
  PODCAST_EPISODE_CURRENT_CARD_CLASS,
  PODCAST_EPISODE_IDLE_CARD_CLASS,
  PODCAST_EPISODE_ROW_CONTENT_CLASS,
} from "../../components/podcast/podcastEpisodeListStyles";
import { useToast } from "../../components/ui";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { usePodcast } from "../../context/PodcastContext";
import {
  getPlaylistById,
  reorderEpisodeInPlaylist,
  removeEpisodeFromPlaylist,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { getErrorMessage } from "./podcastFeedFormat";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";

interface EpisodeBatchItem {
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
    position_seconds?: number;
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
}

function getEpisodeMembershipKey(episodeIds: number[]): string {
  return [...episodeIds].sort((a, b) => a - b).join(",");
}

function getEpisodeDataKey(
  localOnlyMode: boolean,
  episodeIds: number[],
): string {
  return `${localOnlyMode ? "local" : "remote"}:${getEpisodeMembershipKey(episodeIds)}`;
}

function sortEpisodeBatchItems(
  items: EpisodeBatchItem[],
  episodeIds: number[],
): EpisodeBatchItem[] {
  const indexMap = new Map<number, number>();
  episodeIds.forEach((id, index) => indexMap.set(id, index));
  return [...items].sort(
    (a, b) =>
      (indexMap.get(a.episode.id) ?? Number.MAX_SAFE_INTEGER) -
      (indexMap.get(b.episode.id) ?? Number.MAX_SAFE_INTEGER),
  );
}

interface SortablePlaylistEpisodeRowProps {
  index: number;
  isCurrent: boolean;
  isCurrentAndPlaying: boolean;
  isReordering: boolean;
  item: EpisodeBatchItem;
  itemCount: number;
  onPlay: (
    item: EpisodeBatchItem,
    startPosition?: number | null,
  ) => Promise<void>;
  onRemove: (episodeId: number) => Promise<void>;
}

function SortablePlaylistEpisodeRow({
  index,
  isCurrent,
  isCurrentAndPlaying,
  isReordering,
  item,
  itemCount,
  onPlay,
  onRemove,
}: SortablePlaylistEpisodeRowProps) {
  const { formatter, t } = useI18n();
  const hasReorderTarget = itemCount > 1;
  const canReorder = hasReorderTarget && !isReordering;
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.episode.id, disabled: !canReorder });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 1 : undefined,
  };
  const handleProps = canReorder ? { ...attributes, ...listeners } : {};
  const coverImageUrl =
    resolveListCoverImageUrl(item.episode) ||
    resolveListCoverImageUrl(item.feed);

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-episode-id={item.episode.id}
      aria-current={isCurrent ? "true" : undefined}
      className={`${PODCAST_EPISODE_ROW_CONTENT_CLASS} rounded-lg border transition-colors ${
        isCurrent
          ? PODCAST_EPISODE_CURRENT_CARD_CLASS
          : PODCAST_EPISODE_IDLE_CARD_CLASS
      } ${isDragging ? "relative opacity-70 shadow-sm" : ""}`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        aria-label={t("podcast:playlists.detail.reorder", {
          title: item.episode.title,
        })}
        disabled={!canReorder}
        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} touch-none text-text-muted hover:text-text-primary ${
          hasReorderTarget
            ? "cursor-grab opacity-100 active:cursor-grabbing"
            : "cursor-not-allowed opacity-20"
        }`}
        title={t("podcast:playlists.detail.dragHint")}
        {...handleProps}
      >
        <GripVertical className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
      </button>

      <span
        className={`w-6 shrink-0 text-center text-xs ${
          isCurrent ? "text-action-primary-bg" : "text-text-muted"
        }`}
      >
        {formatter.formatNumber(index + 1)}
      </span>

      <PodcastCoverPlayButton
        imageUrl={coverImageUrl}
        isCurrent={isCurrent}
        isPlaying={isCurrentAndPlaying}
        onClick={() => void onPlay(item, 0)}
        sizeClassName={PODCAST_EPISODE_COVER_SIZE_CLASS}
        iconClassName={PODCAST_EPISODE_COVER_ICON_CLASS}
        fallbackIconClassName={PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS}
      />

      <div className="flex-1 min-w-0">
        <p
          className={`line-clamp-2 text-sm font-medium leading-snug sm:text-base ${
            isCurrent ? "text-action-primary-bg" : "text-text-primary"
          }`}
        >
          {item.episode.title}
        </p>
        <p className="truncate text-xs text-text-muted">{item.feed.title}</p>
      </div>

      <button
        type="button"
        aria-label={t("podcast:playlists.detail.removeEpisode", {
          title: item.episode.title,
        })}
        onClick={() => void onRemove(item.episode.id)}
        disabled={isReordering}
        className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-status-error-fg/20 hover:bg-status-error-fg/10 hover:text-status-error-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring/50 disabled:cursor-not-allowed disabled:opacity-35`}
        title={t("podcast:feed.download.removeAction")}
      >
        <X className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
      </button>
    </div>
  );
}

export default function PodcastPlaylistDetailView() {
  const { playlistId = "" } = useParams();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { t } = useI18n();
  const { playEpisode, currentEpisode, isPlaying } = usePodcast();
  const [playlist, setPlaylist] = useState<PodcastPlaylist | null>(null);
  const [playlistLoaded, setPlaylistLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<EpisodeBatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [itemsReloadVersion, setItemsReloadVersion] = useState(0);
  const [isReordering, setIsReordering] = useState(false);
  const showLoading = useDelayedLoading(!playlistLoaded || loading);
  const loadedEpisodeDataKeyRef = useRef<string | null>(null);
  const playlistReadSequence = useRef(0);
  const hasLoadedPlaylist = useRef(false);
  const reorderInFlightRef = useRef(false);
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const localOnlyMode =
    isDesktopRuntime() &&
    desktopRuntimeState?.desktopRuntimeMode === "local-only";

  const episodeIds = useMemo(
    () => playlist?.items.map((item) => item.episodeId) ?? [],
    [playlist],
  );
  const episodeIdsKey = useMemo(() => episodeIds.join(","), [episodeIds]);
  const episodeDataKey = getEpisodeDataKey(localOnlyMode, episodeIds);
  const playbackQueue = useMemo(
    () => items.map((item) => ({ episode: item.episode, feed: item.feed })),
    [items],
  );
  const playlistSortSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const loadPlaylist = useCallback(async () => {
    const sequence = ++playlistReadSequence.current;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      sequence === playlistReadSequence.current && runtimeCurrent();
    // A same-owner commit rereads in place, without unmounting an active drag.
    if (!hasLoadedPlaylist.current) setPlaylistLoaded(false);
    setLoadError(null);
    try {
      const current = await getPlaylistById(playlistId);
      if (!isCurrent()) return;
      setPlaylist(current);
      hasLoadedPlaylist.current = true;
    } catch (error: unknown) {
      if (!isCurrent()) return;
      const feedback = getErrorMessage(
        error,
        describeMessage("podcast:playlists.detail.loadFailedMessage"),
        "podcast.playlist.load",
      );
      if (!hasLoadedPlaylist.current) {
        setPlaylist(null);
        setLoadError(feedback);
      }
    } finally {
      if (isCurrent()) setPlaylistLoaded(true);
    }
  }, [playlistId]);

  useEffect(() => {
    hasLoadedPlaylist.current = false;
    loadedEpisodeDataKeyRef.current = null;
    setPlaylist(null);
    setItems([]);
    setItemsError(null);
    void loadPlaylist();
    const unsubscribe = subscribePodcastLists(
      () => void loadPlaylist(),
      () => {
        playlistReadSequence.current++;
        hasLoadedPlaylist.current = false;
        loadedEpisodeDataKeyRef.current = null;
        setPlaylistLoaded(false);
        setPlaylist(null);
        setItems([]);
        setItemsError(null);
      },
    );
    return () => {
      unsubscribe();
      playlistReadSequence.current++;
    };
  }, [loadPlaylist]);

  useEffect(() => {
    let cancelled = false;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () => !cancelled && runtimeCurrent();
    async function loadItems() {
      if (!playlist || episodeIds.length === 0) {
        loadedEpisodeDataKeyRef.current = episodeDataKey;
        setItems([]);
        setLoading(false);
        return;
      }

      if (loadedEpisodeDataKeyRef.current === episodeDataKey) {
        setItems((current) => sortEpisodeBatchItems(current, episodeIds));
        return;
      }

      try {
        setLoading(true);
        setItemsError(null);
        const data = (await readPodcastLibraryEpisodes(episodeIds)).data;
        if (!isCurrent()) return;
        const orderedEpisodeIds = episodeIds;

        loadedEpisodeDataKeyRef.current = getEpisodeDataKey(
          localOnlyMode,
          orderedEpisodeIds,
        );
        setItems(sortEpisodeBatchItems(data, orderedEpisodeIds));
      } catch (error: unknown) {
        if (!isCurrent()) return;
        setItemsError(
          getErrorMessage(
            error,
            describeMessage(
              "podcast:playlists.detail.episodesUnavailableMessage",
            ),
            "podcast.playlist.episodes.load",
          ),
        );
      } finally {
        if (isCurrent()) setLoading(false);
      }
    }

    void loadItems();
    return () => {
      cancelled = true;
    };
  }, [
    playlist,
    episodeIdsKey,
    episodeIds,
    episodeDataKey,
    addToast,
    localOnlyMode,
    itemsReloadVersion,
  ]);

  async function handleRemoveEpisode(episodeId: number) {
    if (!playlist || reorderInFlightRef.current) return;
    try {
      const updatedPlaylist = await removeEpisodeFromPlaylist(
        playlist.id,
        episodeId,
      );
      loadedEpisodeDataKeyRef.current = getEpisodeDataKey(
        localOnlyMode,
        updatedPlaylist.items.map((item) => item.episodeId),
      );
      setPlaylist(updatedPlaylist);
      setItems((prev) => prev.filter((item) => item.episode.id !== episodeId));
      addToast(t("podcast:downloads.episodeRemoved"), "info");
    } catch (error) {
      addToast(
        getErrorMessage(
          error,
          describeMessage("podcast:playlists.detail.episodeNotRemovedMessage"),
          "podcast.playlist.episode.remove",
        ),
        "error",
      );
    }
  }

  const handleEpisodeDragEnd = useCallback(
    async ({ active, over }: DragEndEvent) => {
      if (
        !playlist ||
        reorderInFlightRef.current ||
        !over ||
        active.id === over.id
      ) {
        return;
      }

      const fromIndex = items.findIndex(
        (item) => item.episode.id === active.id,
      );
      const toIndex = items.findIndex((item) => item.episode.id === over.id);
      const movedItem = items[fromIndex];
      if (fromIndex < 0 || toIndex < 0 || !movedItem) return;

      const previousPlaylist = playlist;
      const previousItems = items;
      const nextItems = arrayMove(items, fromIndex, toIndex);
      reorderInFlightRef.current = true;
      setIsReordering(true);
      setItems(nextItems);

      try {
        const updatedPlaylist = await reorderEpisodeInPlaylist(
          previousPlaylist,
          movedItem.episode.id,
          fromIndex,
          toIndex,
        );
        const updatedEpisodeIds = updatedPlaylist.items.map(
          (item) => item.episodeId,
        );
        loadedEpisodeDataKeyRef.current = getEpisodeDataKey(
          localOnlyMode,
          updatedEpisodeIds,
        );
        setPlaylist(updatedPlaylist);
        setItems((current) =>
          sortEpisodeBatchItems(current, updatedEpisodeIds),
        );
      } catch (error: unknown) {
        let restoredPlaylist = previousPlaylist;
        try {
          restoredPlaylist =
            (await getPlaylistById(previousPlaylist.id)) ?? previousPlaylist;
        } catch {
          // Keep the pre-drag snapshot when the server order cannot be reloaded.
        }
        const restoredEpisodeIds = restoredPlaylist.items.map(
          (item) => item.episodeId,
        );
        loadedEpisodeDataKeyRef.current = getEpisodeDataKey(
          localOnlyMode,
          restoredEpisodeIds,
        );
        setPlaylist(restoredPlaylist);
        setItems(sortEpisodeBatchItems(previousItems, restoredEpisodeIds));
        addToast(
          getErrorMessage(
            error,
            describeMessage("podcast:playlists.detail.episodeNotMovedMessage"),
            "podcast.playlist.episode.reorder",
          ),
          "error",
        );
      } finally {
        reorderInFlightRef.current = false;
        setIsReordering(false);
      }
    },
    [addToast, items, localOnlyMode, playlist],
  );

  const handlePlayFromItem = useCallback(
    async (item: EpisodeBatchItem, startPosition: number | null = 0) => {
      if (!playlist) return;
      await playEpisode(item.episode, item.feed, startPosition, playbackQueue, {
        mode: "playlist",
        playlistId: playlist.id,
        playlistName: playlist.name,
        sourceName: playlist.name,
      });
    },
    [playEpisode, playbackQueue, playlist],
  );

  useDetailedActivitySource({
    ownerId: "web:podcast-playlist",
    domain: "podcast",
    activity: "browsing",
    title: playlist?.name || t("podcast:playlists.detail.activityTitle"),
    resource: {
      type: "podcast_playlist",
      id: playlistId,
      title: playlist?.name,
    },
    data: {
      view: "playlist",
      loading: !playlistLoaded || loading,
      found: playlistLoaded ? Boolean(playlist) : undefined,
      episodeCount: items.length,
      isReordering,
      runtimeMode: localOnlyMode ? "local-only" : "connected",
      currentEpisode: currentEpisode
        ? {
            id: currentEpisode.id,
            title: currentEpisode.title,
            playing: isPlaying,
            belongsToPlaylist: items.some(
              (item) => item.episode.id === currentEpisode.id,
            ),
          }
        : undefined,
      visibleEpisodes: items.slice(0, 12).map((item, index) => ({
        id: item.episode.id,
        title: item.episode.title,
        position: index + 1,
        feed: item.feed.title,
      })),
    },
  });

  if (!playlistLoaded) {
    return (
      <PodcastLayout title={t("podcast:tabs.playlists")}>
        <div className="min-h-5" aria-live="polite">
          {showLoading ? (
            <span className="text-text-muted">
              {t("podcast:playlists.detail.loading")}
            </span>
          ) : null}
        </div>
      </PodcastLayout>
    );
  }

  if (!playlist) {
    return (
      <PodcastLayout title={t("podcast:tabs.playlists")}>
        <div className="space-y-4 py-20 text-center">
          <h1 className="text-lg font-semibold text-text-primary">
            {t(
              loadError
                ? "podcast:playlists.detail.unavailableTitle"
                : "podcast:playlists.detail.notFoundTitle",
            )}
          </h1>
          <p className="text-sm text-text-secondary">
            {loadError || t("podcast:playlists.detail.deletedMessage")}
          </p>
          <div className="flex justify-center gap-3">
            {loadError ? (
              <button
                type="button"
                onClick={() => void loadPlaylist()}
                className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                {t("common:actions.retry")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => navigate("/podcast/playlists")}
              className="rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-primary"
            >
              {t("podcast:playlists.detail.back")}
            </button>
          </div>
        </div>
      </PodcastLayout>
    );
  }

  return (
    <PodcastLayout title={playlist.name}>
      <div className="mb-6">
        <button
          onClick={() => navigate("/podcast/playlists")}
          className="inline-flex items-center gap-2 text-text-muted hover:text-text-primary"
        >
          <BackArrowIcon className="w-4 h-4" />
          {t("common:actions.back")}
        </button>
        <h1
          dir="auto"
          className="mt-3 break-words text-2xl font-bold tracking-tight text-text-primary sm:text-3xl"
        >
          {playlist.name}
        </h1>
      </div>

      {itemsError && items.length === 0 ? (
        <div
          role="alert"
          className="mb-4 rounded-2xl border border-status-error-fg/25 bg-status-error-fg/5 p-4"
        >
          <p className="text-sm text-text-secondary">{itemsError}</p>
          <button
            type="button"
            onClick={() => setItemsReloadVersion((version) => version + 1)}
            className="mt-3 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
          >
            {t("common:actions.retry")}
          </button>
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="min-h-5" aria-live="polite">
          {showLoading ? (
            <span className="text-text-muted">
              {t("podcast:playlists.detail.loading")}
            </span>
          ) : null}
        </div>
      ) : !itemsError && items.length === 0 ? (
        <div className="py-16 text-center text-text-muted">
          {t("podcast:playlists.detail.empty")}
        </div>
      ) : items.length > 0 ? (
        <DndContext
          sensors={playlistSortSensors}
          collisionDetection={closestCenter}
          onDragEnd={(event) => void handleEpisodeDragEnd(event)}
        >
          <SortableContext
            items={items.map((item) => item.episode.id)}
            strategy={verticalListSortingStrategy}
          >
            <div className="space-y-2">
              {items.map((item, index) => {
                const isCurrent = currentEpisode?.id === item.episode.id;
                return (
                  <SortablePlaylistEpisodeRow
                    key={item.episode.id}
                    index={index}
                    isCurrent={isCurrent}
                    isCurrentAndPlaying={isCurrent && isPlaying}
                    isReordering={isReordering}
                    item={item}
                    itemCount={items.length}
                    onPlay={handlePlayFromItem}
                    onRemove={handleRemoveEpisode}
                  />
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      ) : null}
    </PodcastLayout>
  );
}
