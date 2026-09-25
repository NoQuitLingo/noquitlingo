import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authService } from "@lumoralingo/api";
import { readMobilePodcastLibraryEpisodes } from "./libraryQueries";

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
  const itemsRef = useRef(itemsByEpisodeId);
  itemsRef.current = itemsByEpisodeId;
  const generation = useRef(0);
  useEffect(
    () =>
      cache.subscribe((event) => {
        if (
          event.kind === "scope" ||
          event.scope !== admission.scope ||
          event.mode === "refresh" ||
          event.mode === "repair"
        )
          return;
        if (event.domains && !event.domains.includes("podcast-catalog")) return;
        generation.current += 1;
        setLoaded({ admission, items: EMPTY_ITEMS });
      }),
    [admission, cache],
  );
  const coverDataKey = getPodcastPlaylistCoverDataKey(playlists);
  const coverPlaylists = useMemo(() => playlists, [coverDataKey]);

  useEffect(() => {
    if (!enabled || !admission.scope) return;
    const missingEpisodeIds = getPodcastPlaylistCoverEpisodeIds(
      coverPlaylists,
    ).filter((episodeId) => !itemsRef.current.has(episodeId));
    if (missingEpisodeIds.length === 0) return;

    let cancelled = false;
    const started = generation.current;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    const publish = (items: PodcastPlaylistCoverBatchItem[]) => {
      if (
        cancelled ||
        started !== generation.current ||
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
    };
    void (async () => {
      try {
        const result = await readMobilePodcastLibraryEpisodes(
          missingEpisodeIds,
          {
            onCached: (cached) => publish(cached.data),
          },
        );
        publish(result.data);
      } catch {
        // Optional artwork must not block choosing or opening a playlist.
      }
    })();

    return () => {
      cancelled = true;
    };
    // Publishing disk metadata must not cancel its pending online validation.
  }, [admission, cache, coverPlaylists, enabled]);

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
