import { apiPost, type PodcastRecordInput } from "@lumoralingo/api";
import type { CachedPodcastLibraryEpisode } from "../../clientCache/resources/podcastLibrary";
import type { CachedPodcastFeed } from "../../clientCache/resources/podcastCatalog";
import { CacheReadError } from "../../clientCache/errors";
import { LocalDataError, type LocalResource } from "../contracts";
import { readRecords } from "../records";
import { getLocalDataRuntime, readLocalResource } from "../runtime";
import { ingestPodcastRecords, type SavedPodcastEpisode } from "./podcast";

export interface SavedPodcastLibraryRead {
  data: CachedPodcastLibraryEpisode[];
  source: "local";
  complete: boolean;
}
export function podcastLibraryEpisodesLocalResource(
  episodeIds: readonly number[],
): LocalResource<CachedPodcastLibraryEpisode[]> {
  const ids = [...new Set(episodeIds)].sort((a, b) => a - b);
  if (ids.length > 500 || ids.some((id) => !Number.isSafeInteger(id) || id < 1))
    throw new LocalDataError("invalid-data");
  return {
    id: `podcast:episodes:${ids.join(",")}`,
    feature: "podcast",
    collections: ["podcast-episodes", "podcast-feeds"],
    async read(context) {
      const episodes = (
        await readRecords(context, "podcast-episodes", ids.map(String))
      ).map((row) => row.value as unknown as SavedPodcastEpisode);
      const feeds = new Map(
        (
          await readRecords(
            context,
            "podcast-feeds",
            episodes.map((item) => String(item.feed_id)),
          )
        ).map((row) => [row.id, row.value as unknown as CachedPodcastFeed]),
      );
      const data = episodes.flatMap((saved): CachedPodcastLibraryEpisode[] => {
        const feed = feeds.get(String(saved.feed_id));
        if (!feed) return [];
        const {
          preview,
          detail: _detail,
          transcript_available,
          ...episode
        } = saved;
        return [
          {
            episode: {
              ...episode,
              ...preview,
              transcript_status: transcript_available ? "completed" : "none",
            },
            feed,
          },
        ];
      });
      return {
        data: data.length || !ids.length ? data : undefined,
        complete: data.length === ids.length,
      };
    },
    async synchronize(context) {
      for (let offset = 0; offset < ids.length; offset += 50) {
        const items = await apiPost<PodcastRecordInput[]>(
          "/api/podcast/episodes/batch",
          { episode_ids: ids.slice(offset, offset + 50) },
          { signal: context.signal },
        );
        await ingestPodcastRecords(context, items);
      }
    },
  };
}
/** A committed subset never proves an absent episode was deleted remotely. */
export async function readPodcastLibraryEpisodes(
  episodeIds: number[],
  options: {
    onCached?: (result: SavedPodcastLibraryRead) => void;
    signal?: AbortSignal;
    force?: boolean;
    cacheOnly?: boolean;
  } = {},
): Promise<SavedPodcastLibraryRead> {
  const runtime = getLocalDataRuntime();
  if (!runtime) throw new LocalDataError("storage-unavailable");
  const resource = podcastLibraryEpisodesLocalResource(episodeIds),
    context = await runtime.context();
  const saved = await resource.read(context);
  if (options.signal?.aborted) throw new CacheReadError("obsolete");
  if (saved.data)
    options.onCached?.({
      data: saved.data,
      complete: saved.complete,
      source: "local",
    });
  try {
    const data = await readLocalResource(runtime, resource, {
      signal: options.signal,
      localOnly: options.cacheOnly,
      refresh: options.force,
    });
    if (context.signal.aborted || options.signal?.aborted)
      throw new CacheReadError("obsolete");
    return {
      data,
      complete: data.length === new Set(episodeIds).size,
      source: "local",
    };
  } catch (error) {
    if (error instanceof LocalDataError && error.code === "missing")
      throw new CacheReadError("unavailable");
    throw error;
  }
}
