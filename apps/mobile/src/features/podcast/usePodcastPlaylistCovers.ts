import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authService } from "@noquitlingo/api";
import { CacheReadError } from "@noquitlingo/shared/client-cache";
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
  mode: "online" | "cache-only" | "disabled" = "online",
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
    if (mode === "disabled" || !admission.scope) return;
    // Restore the same batch while hidden; selection still validates it even
    // when disk already supplied every cover URL.
    const episodeIds = getPodcastPlaylistCoverEpisodeIds(coverPlaylists);
    if (episodeIds.length === 0) return;

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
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
        episodeIds.forEach((episodeId) => next.set(episodeId, null));
        items.forEach((item) => next.set(item.episode.id, item));
        return { admission, items: next };
      });
    };
    const restore = async (retry = true): Promise<void> => {
      try {
        const result = await readMobilePodcastLibraryEpisodes(episodeIds, {
          cacheOnly: mode === "cache-only",
          onCached: (cached) => publish(cached.data),
        });
        publish(result.data);
      } catch (error) {
        // Cold native rendering can exhaust the first disk admission budget.
        // Give the queue one idle retry, including offline, not a polling loop.
        if (
          retry &&
          mode === "cache-only" &&
          error instanceof CacheReadError &&
          error.code === "unavailable" &&
          !cancelled &&
          started === generation.current &&
          isCurrentRuntime() &&
          cache.getAdmission() === admission
        ) {
          retryTimer = setTimeout(() => {
            if (
              !cancelled &&
              started === generation.current &&
              isCurrentRuntime() &&
              cache.getAdmission() === admission
            )
              void restore(false);
          }, 750);
        }
      }
    };
    void restore();

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
    };
    // Publishing disk metadata must not cancel its pending online validation.
  }, [admission, cache, coverPlaylists, mode]);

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
