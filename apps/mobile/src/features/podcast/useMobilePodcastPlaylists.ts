import { useCallback, useMemo, type SetStateAction } from "react";
import { usePodcastPlaylistsReadModel } from "@lumoralingo/shared";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";

/** Both visible and neighboring surfaces observe committed business records.
 * The application coordinator owns refresh/preparation and connectivity. */
export function useMobilePodcastPlaylists(_enabled = true) {
  const local = usePodcastPlaylistsReadModel();
  const playlists = useMemo(
    () =>
      (local.data ?? []).map((item): PodcastPlaylist => ({
        id: item.id,
        name: item.name,
        isDefault: item.is_default,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        items: item.items.map((entry) => ({
          episodeId: entry.episode_id,
          addedAt: entry.added_at,
        })),
      })),
    [local.data],
  );
  const { refresh, reread } = local;
  const load = useCallback(
    async (force = false) => {
      if (force) await refresh();
      else await reread();
    },
    [refresh, reread],
  );
  // Existing command callers invoke this after persistence. A view never writes
  // another playlist copy or makes an uncommitted edit look saved.
  const setPlaylists = useCallback(
    (_update: SetStateAction<PodcastPlaylist[]>) => {
      // This notification has no awaiting caller; retired account work must
      // settle quietly while current read failures remain in the local model.
      void reread().catch(() => undefined);
    },
    [reread],
  );
  return {
    playlists,
    loading:
      local.data === undefined &&
      (local.isLoading || (!local.failure && local.refreshStatus !== "failed")),
    loadFailed:
      local.data === undefined &&
      !local.isLoading &&
      (Boolean(local.failure) || local.refreshStatus === "failed"),
    load,
    setPlaylists,
  };
}
