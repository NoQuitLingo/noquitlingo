import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { authService, podcastApi } from "@lumoralingo/api";

import { getMobileClientCache } from "../../lib/mobileClientCache";
import { resolveAssetUrl } from "../../utils/navHelpers";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import {
  buildPodcastPlaylistCoverMap,
  getPodcastPlaylistCoverDataKey,
  getPodcastPlaylistCoverEpisodeIds,
  type PodcastPlaylistCoverBatchItem,
} from "./podcastPlaylistCovers";

const EMPTY_ITEMS = new Map<number, PodcastPlaylistCoverBatchItem | null>();

export function usePodcastPlaylistCovers(
  playlists: PodcastPlaylist[],
  enabled = true,
): Record<string, string[]> {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
  );
  const [loaded, setLoaded] = useState(() => ({
    admission,
    items: EMPTY_ITEMS,
  }));
  const itemsByEpisodeId =
    loaded.admission === admission ? loaded.items : EMPTY_ITEMS;
  const coverDataKey = getPodcastPlaylistCoverDataKey(playlists);
  const coverPlaylists = useMemo(() => playlists, [coverDataKey]);

  useEffect(() => {
    if (!enabled || !admission.scope) return;
    const missingEpisodeIds = getPodcastPlaylistCoverEpisodeIds(
      coverPlaylists,
    ).filter((episodeId) => !itemsByEpisodeId.has(episodeId));
    if (missingEpisodeIds.length === 0) return;

    let cancelled = false;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    void (async () => {
      try {
        const items = (await podcastApi.getEpisodesBatch(
          missingEpisodeIds,
        )) as PodcastPlaylistCoverBatchItem[];
        if (
          cancelled ||
          !isCurrentRuntime() ||
          cache.getAdmission() !== admission
        )
          return;
        setLoaded((current) => {
          const next = new Map(
            current.admission === admission ? current.items : EMPTY_ITEMS,
          );
          missingEpisodeIds.forEach((episodeId) => next.set(episodeId, null));
          items.forEach((item) => next.set(item.episode.id, item));
          return { admission, items: next };
        });
      } catch {
        // Optional artwork must not block choosing or opening a playlist.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [admission, cache, coverPlaylists, enabled, itemsByEpisodeId]);

  return useMemo(
    () =>
      buildPodcastPlaylistCoverMap(
        coverPlaylists,
        [...itemsByEpisodeId.values()].filter(
          (item): item is PodcastPlaylistCoverBatchItem => Boolean(item),
        ),
        resolveAssetUrl,
      ),
    [coverPlaylists, itemsByEpisodeId],
  );
}
