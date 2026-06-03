import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Pencil,
  Trash2,
} from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import * as podcastApi from "../../api/podcast";
import { Dialog, DialogButton, Input, useToast } from "../../components/ui";
import { usePodcast } from "../../context/PodcastContext";
import {
  getPlaylistById,
  moveEpisodeInPlaylist,
  pruneMissingEpisodesFromPlaylist,
  removeEpisodeFromPlaylist,
  renamePlaylist,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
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

export default function PodcastPlaylistDetailView() {
  const { playlistId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { playEpisode, currentEpisode, isPlaying } = usePodcast();
  const autoResumeKeyRef = useRef<string | null>(null);
  const [playlist, setPlaylist] = useState<PodcastPlaylist | null>(null);
  const [playlistLoaded, setPlaylistLoaded] = useState(false);
  const [items, setItems] = useState<EpisodeBatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");

  const episodeIds = useMemo(
    () => playlist?.items.map((item) => item.episodeId) ?? [],
    [playlist],
  );
  const episodeIdsKey = useMemo(() => episodeIds.join(","), [episodeIds]);
  const playbackQueue = useMemo(
    () => items.map((item) => ({ episode: item.episode, feed: item.feed })),
    [items],
  );
  const resumeEpisodeId = useMemo(() => {
    const raw = searchParams.get("resume_episode");
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [searchParams]);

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
        setItems([]);
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        const data = (await podcastApi.getEpisodesBatch(
          episodeIds,
        )) as EpisodeBatchItem[];

        const existingIds = data.map((item) => item.episode.id);
        const { playlist: prunedPlaylist, removedCount } =
          await pruneMissingEpisodesFromPlaylist(
            playlist.id,
            existingIds,
          );

        if (removedCount > 0) {
          setPlaylist(prunedPlaylist);
          addToast(
            `${removedCount} unavailable episode${removedCount > 1 ? "s" : ""} removed from playlist`,
            "info",
          );
        }

        const indexMap = new Map<number, number>();
        episodeIds.forEach((id, index) => indexMap.set(id, index));
        const sorted = [...data].sort(
          (a, b) =>
            (indexMap.get(a.episode.id) ?? Number.MAX_SAFE_INTEGER) -
            (indexMap.get(b.episode.id) ?? Number.MAX_SAFE_INTEGER),
        );
        setItems(sorted);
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
  }, [playlist, episodeIdsKey, episodeIds, addToast]);

  async function refreshPlaylist() {
    setPlaylist(await getPlaylistById(playlistId));
  }

  async function handleRename() {
    if (!playlist || !renameValue.trim()) return;
    try {
      await renamePlaylist(playlist.id, renameValue.trim());
      await refreshPlaylist();
      setIsRenameOpen(false);
      addToast("Playlist renamed", "success");
    } catch (error: unknown) {
      addToast("Rename failed: " + getErrorMessage(error), "error");
    }
  }

  async function handleRemoveEpisode(episodeId: number) {
    if (!playlist) return;
    await removeEpisodeFromPlaylist(playlist.id, episodeId);
    await refreshPlaylist();
    setItems((prev) => prev.filter((item) => item.episode.id !== episodeId));
    addToast("Episode removed", "info");
  }

  async function handleMove(episodeId: number, direction: "up" | "down") {
    if (!playlist) return;
    await moveEpisodeInPlaylist(playlist.id, episodeId, direction);
    await refreshPlaylist();
  }

  const handlePlayFromItem = useCallback(async (
    item: EpisodeBatchItem,
    startPosition: number | null = 0,
  ) => {
    if (!playlist) return;
    await playEpisode(item.episode, item.feed, startPosition, playbackQueue, {
      mode: "playlist",
      playlistId: playlist.id,
      playlistName: playlist.name,
    });
  }, [playEpisode, playbackQueue, playlist]);

  useEffect(() => {
    if (!playlist || loading || !resumeEpisodeId || items.length === 0) return;
    const resumeKey = `${playlist.id}:${resumeEpisodeId}`;
    if (autoResumeKeyRef.current === resumeKey) return;

    const item = items.find((entry) => entry.episode.id === resumeEpisodeId);
    if (!item) return;

    autoResumeKeyRef.current = resumeKey;
    void handlePlayFromItem(item, null).then(() => {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("resume_episode");
      setSearchParams(nextParams, { replace: true });
    });
  }, [
    handlePlayFromItem,
    items,
    loading,
    playlist,
    resumeEpisodeId,
    searchParams,
    setSearchParams,
  ]);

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
      <div className="flex items-center justify-between mb-6">
        <button
          onClick={() => navigate("/podcast/playlists")}
          className="inline-flex items-center gap-2 text-text-muted hover:text-text-primary"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>

        <div className="flex items-center gap-2">
          {!playlist.isDefault && (
            <button
              onClick={() => {
                setRenameValue(playlist.name);
                setIsRenameOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg border border-border-default px-3 py-2 text-text-muted hover:text-text-primary"
            >
              <Pencil className="w-4 h-4" />
              Rename
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="text-text-muted">Loading...</div>
      ) : items.length === 0 ? (
        <div className="py-16 text-center text-text-muted">
          This playlist is empty.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item, index) => {
            const isCurrent = currentEpisode?.id === item.episode.id;
            const isCurrentAndPlaying = isCurrent && isPlaying;
            const coverImageUrl =
              resolveListCoverImageUrl(item.episode) ||
              resolveListCoverImageUrl(item.feed);

              return (
                <div
                  key={item.episode.id}
                  aria-current={isCurrent ? "true" : undefined}
                  className={`flex items-center gap-3 rounded-xl border p-3 transition-colors ${
                    isCurrent
                      ? "border-action-primary-bg/40 bg-action-primary-bg/10 shadow-sm"
                      : "border-border-default bg-surface-card"
                  }`}
                >
                  <span
                    className={`w-6 text-center text-xs ${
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
                  sizeClassName="w-12 h-12"
                  iconClassName="w-3.5 h-3.5"
                  fallbackIconClassName="w-4 h-4"
                />

                <div className="flex-1 min-w-0">
                  <p
                    className={`truncate text-sm ${
                      isCurrent ? "text-action-primary-bg" : "text-text-primary"
                    }`}
                  >
                    {item.episode.title}
                  </p>
                  <p className="truncate text-xs text-text-muted">
                    {item.feed.title}
                  </p>
                </div>

                <button
                  onClick={() => void handleMove(item.episode.id, "up")}
                  className="rounded-lg p-2 text-text-muted hover:bg-surface-raised hover:text-text-primary"
                  title="Move up"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>

                <button
                  onClick={() => void handleMove(item.episode.id, "down")}
                  className="rounded-lg p-2 text-text-muted hover:bg-surface-raised hover:text-text-primary"
                  title="Move down"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>

                <button
                  onClick={() => void handleRemoveEpisode(item.episode.id)}
                  className="p-2 rounded-lg text-status-error-fg hover:bg-status-error-fg/10"
                  title="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <Dialog
        isOpen={isRenameOpen}
        onClose={() => setIsRenameOpen(false)}
        title="Rename Playlist"
        footer={
          <>
            <DialogButton
              variant="ghost"
              onClick={() => setIsRenameOpen(false)}
            >
              Cancel
            </DialogButton>
            <DialogButton
              variant="primary"
              onClick={() => void handleRename()}
              disabled={!renameValue.trim()}
            >
              Save
            </DialogButton>
          </>
        }
      >
        <Input
          placeholder="Playlist name"
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleRename();
            }
          }}
        />
      </Dialog>
    </PodcastLayout>
  );
}
