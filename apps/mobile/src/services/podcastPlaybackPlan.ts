import type {
  PodcastCurrentListResponse,
  PodcastEpisode,
  PodcastPlaybackContext,
} from "@lumoralingo/api";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

export type PodcastPlaybackPlanSourceType =
  "playlist" | "channel" | "current_list" | "single_fallback";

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

type PodcastCurrentListEpisodeWindow = {
  current_episode: { episode: PodcastEpisode };
  items?: Array<{ episode: PodcastEpisode }> | null;
  upcoming: Array<{ episode: PodcastEpisode }>;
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
  const currentIndex = episodes.findIndex(
    (episode) => episode.id === currentEpisode.id,
  );
  if (currentIndex < 0) return [currentEpisode];

  const seen = new Set<number>();
  const window = episodes.slice(
    currentIndex,
    currentIndex + desiredLookahead + 1,
  );
  return window.filter((episode) => {
    if (seen.has(episode.id)) return false;
    seen.add(episode.id);
    return true;
  });
}

function getCurrentListEpisodes(list: PodcastCurrentListEpisodeWindow) {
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
      reportMobileActionFailure(error, {
        operation: "podcast.playback_plan.current_list",
        severity: "warning",
      });
    }
  }

  return createPlan({
    currentEpisode,
    items: [{ episode: currentEpisode, uri: currentUri }],
    playbackContext: initialContext,
    sourceType: "single_fallback",
  });
}

export type Media3AutoplayQueueUnderSeedReason =
  "current_list_missing_current" | "source_exhausted" | "uri_resolution_failed";

export type Media3AutoplayQueueRepairResult = {
  playbackPlan: PodcastPlaybackPlan;
  underSeedReason?: Media3AutoplayQueueUnderSeedReason;
};

type Media3AutoplayRepairStage = "current_list" | "current_list_next";

type RepairMedia3AutoplayPlaybackPlanOptions = {
  currentEpisode: PodcastEpisode;
  fetchCurrentList: (limit: number) => Promise<PodcastCurrentListEpisodeWindow>;
  fetchCurrentListNext: (
    episodeId: number,
  ) => Promise<{ episode: PodcastEpisode } | null | undefined>;
  maxSeedItems: number;
  minimumSeedItems?: number;
  onRepairError?: (stage: Media3AutoplayRepairStage, error: unknown) => void;
  playbackPlan: PodcastPlaybackPlan;
  resolveEpisodeUri: (episode: PodcastEpisode) => Promise<string | null>;
};

async function appendResolvableMedia3QueueEpisodes({
  candidateEpisodes,
  maxSeedItems,
  queueItems,
  resolveEpisodeUri,
  seenEpisodeIds,
}: {
  candidateEpisodes: PodcastEpisode[];
  maxSeedItems: number;
  queueItems: PodcastPlaybackPlanItem[];
  resolveEpisodeUri: (episode: PodcastEpisode) => Promise<string | null>;
  seenEpisodeIds: Set<number>;
}) {
  for (const candidateEpisode of candidateEpisodes) {
    if (queueItems.length >= maxSeedItems) return;
    if (seenEpisodeIds.has(candidateEpisode.id)) continue;
    const uri = await resolveEpisodeUri(candidateEpisode);
    if (!uri) continue;
    seenEpisodeIds.add(candidateEpisode.id);
    queueItems.push({ episode: candidateEpisode, uri });
  }
}

async function appendCurrentListNextMedia3QueueEpisodes({
  fetchCurrentListNext,
  maxSeedItems,
  minimumSeedItems,
  queueItems,
  resolveEpisodeUri,
  seenEpisodeIds,
}: {
  fetchCurrentListNext: (
    episodeId: number,
  ) => Promise<{ episode: PodcastEpisode } | null | undefined>;
  maxSeedItems: number;
  minimumSeedItems: number;
  queueItems: PodcastPlaybackPlanItem[];
  resolveEpisodeUri: (episode: PodcastEpisode) => Promise<string | null>;
  seenEpisodeIds: Set<number>;
}): Promise<Media3AutoplayQueueUnderSeedReason | null> {
  while (
    queueItems.length < minimumSeedItems &&
    queueItems.length < maxSeedItems
  ) {
    const lastEpisodeId = queueItems.at(-1)?.episode.id;
    if (!lastEpisodeId) return "source_exhausted";
    const nextItem = await fetchCurrentListNext(lastEpisodeId);
    const nextEpisode = nextItem?.episode;
    if (!nextEpisode) return "source_exhausted";
    if (seenEpisodeIds.has(nextEpisode.id)) return "source_exhausted";
    const uri = await resolveEpisodeUri(nextEpisode);
    if (!uri) return "uri_resolution_failed";
    seenEpisodeIds.add(nextEpisode.id);
    queueItems.push({ episode: nextEpisode, uri });
  }

  return null;
}

function createRepairedMedia3PlaybackPlan(
  playbackPlan: PodcastPlaybackPlan,
  items: PodcastPlaybackPlanItem[],
): PodcastPlaybackPlan {
  const episodes = items.map((item) => item.episode);
  const playbackContext =
    playbackPlan.playbackContext.mode === "playlist" ||
    playbackPlan.playbackContext.mode === "channel"
      ? { ...playbackPlan.playbackContext, queue: episodes }
      : playbackPlan.playbackContext;
  const generatedAtMs = Date.now();

  return {
    ...playbackPlan,
    autoplayNext: items.length > 1,
    generatedAtMs,
    items,
    playbackContext,
    planId: `${playbackPlan.planId}:repaired:${generatedAtMs}`,
  };
}

export async function repairMedia3AutoplayPlaybackPlan({
  currentEpisode,
  fetchCurrentList,
  fetchCurrentListNext,
  maxSeedItems,
  minimumSeedItems = 3,
  onRepairError,
  playbackPlan,
  resolveEpisodeUri,
}: RepairMedia3AutoplayPlaybackPlanOptions): Promise<Media3AutoplayQueueRepairResult> {
  if (playbackPlan.items.length >= minimumSeedItems) {
    return { playbackPlan };
  }

  const repairedItems = [...playbackPlan.items];
  const seenEpisodeIds = new Set(repairedItems.map((item) => item.episode.id));
  let underSeedReason: Media3AutoplayQueueUnderSeedReason = "source_exhausted";

  try {
    const currentList = await fetchCurrentList(maxSeedItems);
    const currentListEpisodes = getCurrentListEpisodes(currentList);
    const currentIndex = currentListEpisodes.findIndex(
      (item) => item.id === currentEpisode.id,
    );
    if (currentIndex >= 0) {
      await appendResolvableMedia3QueueEpisodes({
        candidateEpisodes: currentListEpisodes.slice(currentIndex + 1),
        maxSeedItems,
        queueItems: repairedItems,
        resolveEpisodeUri,
        seenEpisodeIds,
      });
    } else {
      underSeedReason = "current_list_missing_current";
    }
  } catch (error) {
    onRepairError?.("current_list", error);
  }

  if (repairedItems.length < minimumSeedItems) {
    try {
      const nextReason = await appendCurrentListNextMedia3QueueEpisodes({
        fetchCurrentListNext,
        maxSeedItems,
        minimumSeedItems,
        queueItems: repairedItems,
        resolveEpisodeUri,
        seenEpisodeIds,
      });
      underSeedReason = nextReason ?? underSeedReason;
    } catch (error) {
      onRepairError?.("current_list_next", error);
    }
  }

  const repairedPlaybackPlan =
    repairedItems.length === playbackPlan.items.length
      ? playbackPlan
      : createRepairedMedia3PlaybackPlan(playbackPlan, repairedItems);

  return repairedItems.length >= minimumSeedItems
    ? { playbackPlan: repairedPlaybackPlan }
    : { playbackPlan: repairedPlaybackPlan, underSeedReason };
}
