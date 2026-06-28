import type {
  PodcastCurrentListResponse,
  PodcastEpisode,
  PodcastPlaybackContext,
} from "@lumoralingo/api";

export type PodcastPlaybackPlanSourceType =
  | "playlist"
  | "channel"
  | "current_list"
  | "single_fallback";

export type PodcastPlaybackPlanItem = {
  episode: PodcastEpisode;
  uri: string;
};

export type PodcastPlaybackPlan = {
  autoplayNext: boolean;
  currentEpisodeId: number;
  generatedAtMs: number;
  items: PodcastPlaybackPlanItem[];
  playbackContext: PodcastPlaybackContext;
  planId: string;
  sourceType: PodcastPlaybackPlanSourceType;
};

type BuildPodcastPlaybackPlanOptions = {
  currentEpisode: PodcastEpisode;
  currentUri: string;
  desiredLookahead: number;
  fetchCurrentList?: (limit: number) => Promise<PodcastCurrentListResponse>;
  initialContext: PodcastPlaybackContext;
  resolveEpisodeUri: (episode: PodcastEpisode) => Promise<string | null>;
  resolveEpisodeUris?: (
    episodes: PodcastEpisode[],
  ) => Promise<Map<number, string>>;
};

function getQueueEpisodes(context: PodcastPlaybackContext) {
  if (context.mode !== "playlist" && context.mode !== "channel") return [];
  return context.queue ?? [];
}

function uniqueEpisodesFromCurrent(
  episodes: PodcastEpisode[],
  currentEpisode: PodcastEpisode,
  desiredLookahead: number,
) {
  const currentIndex = episodes.findIndex((episode) => episode.id === currentEpisode.id);
  if (currentIndex < 0) return [currentEpisode];

  const seen = new Set<number>();
  const window = episodes.slice(currentIndex, currentIndex + desiredLookahead + 1);
  return window.filter((episode) => {
    if (seen.has(episode.id)) return false;
    seen.add(episode.id);
    return true;
  });
}

function getCurrentListEpisodes(list: PodcastCurrentListResponse) {
  const items = list.items?.length
    ? list.items
    : [list.current_episode, ...list.upcoming];
  return items.map((item) => item.episode);
}

function buildCurrentListContext(
  list: PodcastCurrentListResponse,
  queue: PodcastEpisode[],
  fallback: PodcastPlaybackContext,
): PodcastPlaybackContext {
  if (list.source_type === "playlist" && list.source_id) {
    return {
      mode: "playlist",
      playlistId: list.source_id,
      playlistName: list.source_name ?? undefined,
      queue,
      sourceOrder: list.source_order ?? undefined,
      sourceName: list.source_name ?? undefined,
    };
  }

  if (list.source_type === "channel" && list.source_id) {
    return {
      mode: "channel",
      feedId: Number(list.source_id) || 0,
      feedTitle: list.source_name ?? undefined,
      queue,
      sourceOrder: list.source_order ?? undefined,
      sourceName: list.source_name ?? undefined,
    };
  }

  return fallback;
}

async function resolvePlanItems({
  currentEpisode,
  currentUri,
  episodes,
  resolveEpisodeUri,
  resolveEpisodeUris,
}: {
  currentEpisode: PodcastEpisode;
  currentUri: string;
  episodes: PodcastEpisode[];
  resolveEpisodeUri: (episode: PodcastEpisode) => Promise<string | null>;
  resolveEpisodeUris?: (
    episodes: PodcastEpisode[],
  ) => Promise<Map<number, string>>;
}) {
  const items: PodcastPlaybackPlanItem[] = [];
  const uriMap = resolveEpisodeUris
    ? await resolveEpisodeUris(episodes)
    : new Map<number, string>();
  for (const episode of episodes) {
    const uri =
      uriMap.get(episode.id) ||
      (episode.id === currentEpisode.id
        ? currentUri
        : await resolveEpisodeUri(episode));
    if (!uri) continue;
    items.push({ episode, uri });
  }
  return items;
}

function createPlan({
  currentEpisode,
  items,
  playbackContext,
  sourceType,
}: {
  currentEpisode: PodcastEpisode;
  items: PodcastPlaybackPlanItem[];
  playbackContext: PodcastPlaybackContext;
  sourceType: PodcastPlaybackPlanSourceType;
}): PodcastPlaybackPlan {
  const generatedAtMs = Date.now();
  return {
    autoplayNext: items.length > 1,
    currentEpisodeId: currentEpisode.id,
    generatedAtMs,
    items,
    playbackContext,
    planId: `${sourceType}:${currentEpisode.id}:${generatedAtMs}`,
    sourceType,
  };
}

export async function buildPodcastPlaybackPlan({
  currentEpisode,
  currentUri,
  desiredLookahead,
  fetchCurrentList,
  initialContext,
  resolveEpisodeUri,
  resolveEpisodeUris,
}: BuildPodcastPlaybackPlanOptions): Promise<PodcastPlaybackPlan> {
  const explicitQueue = getQueueEpisodes(initialContext);
  if (
    (initialContext.mode === "playlist" || initialContext.mode === "channel") &&
    explicitQueue.length > 0
  ) {
    const episodes = uniqueEpisodesFromCurrent(
      explicitQueue,
      currentEpisode,
      desiredLookahead,
    );
    if (episodes.length > 1) {
      const playbackContext = { ...initialContext, queue: episodes };
      const items = await resolvePlanItems({
        currentEpisode,
        currentUri,
        episodes,
        resolveEpisodeUri,
        resolveEpisodeUris,
      });
      if (items.length > 1) {
        return createPlan({
          currentEpisode,
          items,
          playbackContext,
          sourceType: initialContext.mode,
        });
      }
    }
  }

  if (fetchCurrentList) {
    try {
      const list = await fetchCurrentList(desiredLookahead + 1);
      const currentListEpisodes = uniqueEpisodesFromCurrent(
        getCurrentListEpisodes(list),
        currentEpisode,
        desiredLookahead,
      );
      if (currentListEpisodes.length > 1) {
        const playbackContext = buildCurrentListContext(
          list,
          currentListEpisodes,
          initialContext,
        );
        const items = await resolvePlanItems({
          currentEpisode,
          currentUri,
          episodes: currentListEpisodes,
          resolveEpisodeUri,
          resolveEpisodeUris,
        });
        if (items.length > 1) {
          return createPlan({
            currentEpisode,
            items,
            playbackContext,
            sourceType: "current_list",
          });
        }
      }
    } catch (error) {
      console.warn("[PodcastPlaybackPlan] Failed to resolve current-list plan:", error);
    }
  }

  return createPlan({
    currentEpisode,
    items: [{ episode: currentEpisode, uri: currentUri }],
    playbackContext: initialContext,
    sourceType: "single_fallback",
  });
}
