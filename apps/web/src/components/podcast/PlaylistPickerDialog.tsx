import { useEffect, useMemo, useState } from "react";
import { Check, ListPlus, Plus } from "lucide-react";
import { Dialog, DialogButton, Input, useToast } from "../ui";
import {
  addEpisodeToPlaylist,
  createPlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import type {
  LocalPodcastEpisodeLike,
  LocalPodcastFeedLike,
} from "../../utils/podcastLocalAdapter";

interface PlaylistPickerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  episodeId: number | null;
  episodeTitle?: string;
  episode?: LocalPodcastEpisodeLike | null;
  feed?: LocalPodcastFeedLike | null;
}

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  return "Unknown error";
};

export default function PlaylistPickerDialog({
  isOpen,
  onClose,
  episodeId,
  episodeTitle,
  episode,
  feed,
}: PlaylistPickerDialogProps) {
  const { addToast } = useToast();
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!isOpen) {
      setNewPlaylistName("");
      return;
    }
    void getPlaylists()
      .then((data) => {
        if (!cancelled) {
          setPlaylists(data);
        }
      })
      .catch((error: unknown) => {
        addToast(
          "Failed to load playlists: " + getErrorMessage(error),
          "error",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [addToast, isOpen]);

  const normalizedName = useMemo(
    () => newPlaylistName.trim(),
    [newPlaylistName],
  );

  function isAlreadyInPlaylist(playlist: PodcastPlaylist): boolean {
    if (episodeId == null) return false;
    return playlist.items.some((item) => item.episodeId === episodeId);
  }

  function handleClose() {
    if (!saving) onClose();
  }

  async function addToPlaylist(playlist: PodcastPlaylist) {
    if (episodeId == null) return;
    try {
      setSaving(true);
      const before = playlist.items.some(
        (item) => item.episodeId === episodeId,
      );
      if (before) {
        addToast(`Already in ${playlist.name}`, "info");
        return;
      }
      await addEpisodeToPlaylist(playlist.id, episodeId, episode, feed);
      addToast(`Added to ${playlist.name}`, "success");
      setPlaylists(await getPlaylists());
      onClose();
    } catch (error: unknown) {
      addToast("Failed to add playlist: " + getErrorMessage(error), "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateAndAdd() {
    if (!normalizedName || episodeId == null) return;
    try {
      setSaving(true);
      const playlist = await createPlaylist(normalizedName);
      await addEpisodeToPlaylist(playlist.id, episodeId, episode, feed);
      addToast(`Added to ${playlist.name}`, "success");
      setPlaylists(await getPlaylists());
      setNewPlaylistName("");
      onClose();
    } catch (error: unknown) {
      addToast("Failed to create playlist: " + getErrorMessage(error), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title="Add to Playlist"
      maxWidth="max-w-lg"
      footer={
        <>
          <DialogButton variant="ghost" onClick={handleClose} disabled={saving}>
            Cancel
          </DialogButton>
          <DialogButton
            variant="primary"
            onClick={handleCreateAndAdd}
            disabled={!normalizedName || saving || episodeId == null}
          >
            <Plus className="w-4 h-4 inline mr-1" />
            Create and Add
          </DialogButton>
        </>
      }
    >
      <div className="space-y-5">
        {episodeTitle && (
          <p className="line-clamp-2 text-sm text-text-secondary">
            {episodeTitle}
          </p>
        )}

        <div className="space-y-2">
          <p className="text-xs uppercase tracking-wider text-text-muted">
            Create New Playlist
          </p>
          <Input
            placeholder="Playlist name"
            value={newPlaylistName}
            onChange={(e) => setNewPlaylistName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreateAndAdd();
              }
            }}
          />
        </div>

        <div className="space-y-2">
          <p className="text-xs uppercase tracking-wider text-text-muted">
            Existing Playlists
          </p>
          {playlists.length === 0 ? (
            <div className="rounded-xl border border-border-default bg-surface-card p-4 text-sm text-text-muted">
              No playlists yet. Create one above.
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
              {playlists.map((playlist) => {
                const already = isAlreadyInPlaylist(playlist);
                return (
                  <button
                    key={playlist.id}
                    onClick={() => void addToPlaylist(playlist)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-border-default bg-surface-card px-3 py-2 text-left hover:bg-surface-raised"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-text-primary">
                        {playlist.name}
                      </p>
                      <p className="text-xs text-text-muted">
                        {playlist.items.length} episodes
                      </p>
                    </div>
                    {already ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-status-success-fg">
                        <Check className="w-3.5 h-3.5" /> Added
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] text-action-primary-bg">
                        <ListPlus className="w-3.5 h-3.5" /> Add
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
