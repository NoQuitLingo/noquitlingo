import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowDown, ArrowUp, X } from "lucide-react";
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
import * as podcastApi from "../../api/podcast";
import { useToast } from "../../components/ui";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { usePodcast } from "../../context/PodcastContext";
import {
  getPlaylistById,
  moveEpisodeInPlaylist,
  pruneMissingEpisodesFromPlaylist,
  removeEpisodeFromPlaylist,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { getLocalPodcastEpisodesBatch } from "../../utils/podcastLocalAdapter";
import { getErrorMessage } from "./podcastFeedFormat";
import { resolveListCoverImageUrl } from "../../utils/coverResource";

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

export default function PodcastPlaylistDetailView() {
  const { playlistId = "" } = useParams();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { playEpisode, currentEpisode, isPlaying } = usePodcast();
  const [playlist, setPlaylist] = useState<PodcastPlaylist | null>(null);
  const [playlistLoaded, setPlaylistLoaded] = useState(false);
  const [items, setItems] = useState<EpisodeBatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const loadedEpisodeDataKeyRef = useRef<string | null>(null);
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
  const loadPlaylist = useCallback(async () => {
    setPlaylistLoaded(false);
    try {
      const current = await getPlaylistById(playlistId);
      setPlaylist(current);
    } catch (error: unknown) {
      setPlaylist(null);
      addToast("Failed to load playlist: " + getErrorMessage(error), "error");
    } finally {
      setPlaylistLoaded(true);
    }
  }, [addToast, playlistId]);

  useEffect(() => {
    void loadPlaylist();
  }, [loadPlaylist]);

  useEffect(() => {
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
        const data = localOnlyMode
          ? await getLocalPodcastEpisodesBatch(episodeIds)
          : ((await podcastApi.getEpisodesBatch(
              episodeIds,
            )) as EpisodeBatchItem[]);

        let orderedEpisodeIds = episodeIds;
        if (!localOnlyMode) {
          const existingIds = data.map((item) => item.episode.id);
          const { playlist: prunedPlaylist, removedCount } =
            await pruneMissingEpisodesFromPlaylist(playlist.id, existingIds);

          if (removedCount > 0) {
            orderedEpisodeIds = prunedPlaylist.items.map(
              (item) => item.episodeId,
            );
            setPlaylist(prunedPlaylist);
            addToast(
              `${removedCount} unavailable episode${removedCount > 1 ? "s" : ""} removed from playlist`,
              "info",
            );
          }
        }

        loadedEpisodeDataKeyRef.current = getEpisodeDataKey(
          localOnlyMode,
          orderedEpisodeIds,
        );
        setItems(sortEpisodeBatchItems(data, orderedEpisodeIds));
      } catch (error: unknown) {
        addToast(
          "Failed to load playlist episodes: " + getErrorMessage(error),
          "error",
        );
      } finally {
        setLoading(false);
      }
    }

    void loadItems();
  }, [
    playlist,
    episodeIdsKey,
    episodeIds,
    episodeDataKey,
    addToast,
    localOnlyMode,
  ]);

  async function handleRemoveEpisode(episodeId: number) {
    if (!playlist) return;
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
    addToast("Episode removed", "info");
  }

  async function handleMove(episodeId: number, direction: "up" | "down") {
    if (!playlist) return;
    const updatedPlaylist = await moveEpisodeInPlaylist(
      playlist.id,
      episodeId,
      direction,
    );
    const updatedEpisodeIds = updatedPlaylist.items.map(
      (item) => item.episodeId,
    );
    setPlaylist(updatedPlaylist);
    setItems((current) => sortEpisodeBatchItems(current, updatedEpisodeIds));
  }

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

  if (!playlistLoaded) {
    return (
      <PodcastLayout title="Playlist">
        <div className="text-text-muted">Loading...</div>
      </PodcastLayout>
    );
  }

  if (!playlist) {
    return (
      <PodcastLayout title="Playlist">
        <div className="text-center py-20 space-y-4">
          <p className="text-text-muted">Playlist not found</p>
          <button
            onClick={() => navigate("/podcast/playlists")}
            className="rounded-lg border border-border-default px-4 py-2 text-text-muted"
          >
            Back to Playlists
          </button>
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
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
      </div>

      {loading ? (
        <div className="text-text-muted">Loading...</div>
      ) : items.length === 0 ? (
        <div className="py-16 text-center text-text-muted">
          This playlist is empty.
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item, index) => {
            const isCurrent = currentEpisode?.id === item.episode.id;
            const isCurrentAndPlaying = isCurrent && isPlaying;
            const coverImageUrl =
              resolveListCoverImageUrl(item.episode) ||
              resolveListCoverImageUrl(item.feed);

            return (
              <div
                key={item.episode.id}
                data-episode-id={item.episode.id}
                aria-current={isCurrent ? "true" : undefined}
                className={`${PODCAST_EPISODE_ROW_CONTENT_CLASS} rounded-lg border transition-colors ${
                  isCurrent
                    ? PODCAST_EPISODE_CURRENT_CARD_CLASS
                    : PODCAST_EPISODE_IDLE_CARD_CLASS
                }`}
              >
                <span
                  className={`w-6 shrink-0 text-center text-xs ${
                    isCurrent ? "text-action-primary-bg" : "text-text-muted"
                  }`}
                >
                  {index + 1}
                </span>
                <PodcastCoverPlayButton
                  imageUrl={coverImageUrl}
                  isCurrent={isCurrent}
                  isPlaying={isCurrentAndPlaying}
                  onClick={() => void handlePlayFromItem(item, 0)}
                  sizeClassName={PODCAST_EPISODE_COVER_SIZE_CLASS}
                  iconClassName={PODCAST_EPISODE_COVER_ICON_CLASS}
                  fallbackIconClassName={
                    PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS
                  }
                />

                <div className="flex-1 min-w-0">
                  <p
                    className={`line-clamp-2 text-sm font-medium leading-snug sm:text-base ${
                      isCurrent ? "text-action-primary-bg" : "text-text-primary"
                    }`}
                  >
                    {item.episode.title}
                  </p>
                  <p className="truncate text-xs text-text-muted">
                    {item.feed.title}
                  </p>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => void handleMove(item.episode.id, "up")}
                    disabled={index === 0}
                    className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-border hover:bg-surface-raised hover:text-text-primary disabled:pointer-events-none disabled:opacity-20`}
                    title="Move up"
                  >
                    <ArrowUp className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
                  </button>

                  <button
                    onClick={() => void handleMove(item.episode.id, "down")}
                    disabled={index === items.length - 1}
                    className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-border hover:bg-surface-raised hover:text-text-primary disabled:pointer-events-none disabled:opacity-20`}
                    title="Move down"
                  >
                    <ArrowDown className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
                  </button>

                  <button
                    onClick={() => void handleRemoveEpisode(item.episode.id)}
                    className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-status-error-fg/20 hover:bg-status-error-fg/10 hover:text-status-error-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring/50`}
                    title="Remove"
                  >
                    <X className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </PodcastLayout>
  );
}
