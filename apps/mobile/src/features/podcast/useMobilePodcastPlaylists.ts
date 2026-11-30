import { useCallback, useMemo, type SetStateAction } from "react";
import { usePodcastPlaylistsReadModel } from "@lumoralingo/shared";
import { useManualRefresh } from "../../hooks/useManualRefresh";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";

/** Neighboring surfaces still observe committed records. Only a visible tab or
 * picker requests its own refresh; background preparation has another owner. */
export function useMobilePodcastPlaylists(synchronize = true) {
  const local = usePodcastPlaylistsReadModel(synchronize);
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
  const retryRead = useCallback(() => {
    refreshMobileQueryConnectivity();
    return refresh();
  }, [refresh]);
  const { refreshing: retrying, refresh: retry } = useManualRefresh(
    retryRead,
    getMobileClientCache().getScope(),
  );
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
    retrying,
    retry,
    load,
    setPlaylists,
  };
}
