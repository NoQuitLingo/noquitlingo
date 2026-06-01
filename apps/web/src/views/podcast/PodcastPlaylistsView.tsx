import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ListMusic, Plus, Trash2 } from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import {
  createPlaylist,
  deletePlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import { Dialog, DialogButton, Input, useToast } from "../../components/ui";
import { getErrorMessage } from "./podcastFeedFormat";

export default function PodcastPlaylistsView() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [loading, setLoading] = useState(true);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<PodcastPlaylist | null>(
    null,
  );

  const loadPlaylists = useCallback(async () => {
    try {
      setLoading(true);
      setPlaylists(await getPlaylists());
    } catch (error: unknown) {
      addToast("Failed to load playlists: " + getErrorMessage(error), "error");
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadPlaylists();
  }, [loadPlaylists]);

  async function handleCreate() {
    const name = newPlaylistName.trim();
    if (!name) return;
    try {
      const playlist = await createPlaylist(name);
      await loadPlaylists();
      addToast("Playlist created", "success");
      setIsCreateOpen(false);
      setNewPlaylistName("");
      navigate(`/podcast/playlist/${playlist.id}`);
    } catch (error: unknown) {
      addToast("Failed to create playlist: " + getErrorMessage(error), "error");
    }
  }

  async function handleDeleteConfirmed() {
    if (!deleteTarget) return;
    await deletePlaylist(deleteTarget.id);
    await loadPlaylists();
    setDeleteTarget(null);
    addToast("Playlist deleted", "info");
  }

  return (
    <PodcastLayout title="Playlists">
      <div className="flex items-center justify-between mb-6">
        <p className="text-sm text-text-muted">{playlists.length} playlists</p>
        <button
          onClick={() => setIsCreateOpen(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-action-primary-bg px-4 py-2 font-semibold text-text-inverse"
        >
          <Plus className="w-4 h-4" />
          New Playlist
        </button>
      </div>

      {loading ? (
        <div className="text-text-muted">Loading...</div>
      ) : playlists.length === 0 ? (
        <div className="text-center py-16 space-y-4">
          <ListMusic className="mx-auto h-12 w-12 text-text-muted" />
          <h3 className="text-lg text-text-primary">No playlists yet</h3>
          <p className="text-sm text-text-muted">
            Create a playlist and add episodes from feed pages.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {playlists.map((playlist) => (
            <div
              key={playlist.id}
              className="flex items-center gap-4 rounded-xl border border-border-default bg-surface-card p-4"
            >
              <button
                onClick={() => navigate(`/podcast/playlist/${playlist.id}`)}
                className="flex-1 min-w-0 text-left"
              >
                <p className="truncate font-medium text-text-primary">
                  {playlist.name}
                </p>
                <p className="mt-1 text-xs text-text-muted">
                  {playlist.items.length} episodes
                </p>
              </button>

              <button
                onClick={() => setDeleteTarget(playlist)}
                className="p-2 rounded-lg text-status-error-fg hover:bg-status-error-fg/10"
                title="Delete playlist"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      <Dialog
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        title="Create Playlist"
        footer={
          <>
            <DialogButton
              variant="ghost"
              onClick={() => setIsCreateOpen(false)}
            >
              Cancel
            </DialogButton>
            <DialogButton
              variant="primary"
              onClick={() => void handleCreate()}
              disabled={!newPlaylistName.trim()}
            >
              Create
            </DialogButton>
          </>
        }
      >
        <Input
          placeholder="Playlist name"
          value={newPlaylistName}
          onChange={(e) => setNewPlaylistName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleCreate();
            }
          }}
        />
      </Dialog>

      <Dialog
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Delete Playlist"
        footer={
          <>
            <DialogButton variant="ghost" onClick={() => setDeleteTarget(null)}>
              Cancel
            </DialogButton>
            <DialogButton
              variant="danger"
              onClick={() => void handleDeleteConfirmed()}
            >
              Delete
            </DialogButton>
          </>
        }
      >
        <p>
          Delete playlist{" "}
          <span className="text-text-primary">{deleteTarget?.name}</span>? This
          does not affect downloaded audio.
        </p>
      </Dialog>
    </PodcastLayout>
  );
}
