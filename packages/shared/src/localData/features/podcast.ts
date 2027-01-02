import {
  authService,
  bindPodcastRecordIngestion,
  podcastApi,
  runWithRequestDeadline,
  subscribeApiMutations,
  type PodcastRecordInput,
  type PodcastEpisodeProgressFilter,
} from "@noquitlingo/api";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import { CacheReadError } from "../../clientCache/errors";
import {
  projectPodcastSubscriptions,
  type CachedPodcastFeed,
} from "../../clientCache/resources/podcastCatalog";
import {
  projectPodcastFeedPage,
  projectPodcastFeedStatePage,
  type CachedPodcastEpisodeCore,
  type CachedPodcastFeedStatePage,
} from "../../clientCache/resources/podcastFeed";
import {
  type LocalReadContext,
  type LocalResource,
  type LocalRecord,
  LocalDataError,
} from "../contracts";
import {
  projectedRecord,
  publishMembershipPage,
  readCheckpointRecords,
  readLocalWindow,
  readRecord,
  readRecords,
  recordObject,
  requestLocalJson,
  newestFirst,
} from "../records";
import { defineFeatureData } from "../registry";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { podcastRecentlyPlayedLocalResource } from "./podcastPositionPreviews";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import { reportSharedActionFailure } from "../../utils/actionFailureFeedback";
import {
  BACKGROUND_PREPARATION_REFRESH_MS,
  preparationRevision,
  prepareResource,
} from "../preparation";

import { registerIosPodcastPositionReplay } from "./iosPodcastPosition";

export const podcastData = defineFeatureData({
  id: "podcast",
  preparation: {
    mode: "coordinated",
    owner: "registerPodcastPreparation",
    detail:
      "Sync subscriptions and recent/feed pages in bounded turns; download and transcription owners remain separate.",
  },
  resources: [
    {
      id: "subscriptions",
      policy: "synced-records",
      owner: "podcast-records",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "episodes",
      policy: "synced-records",
      owner: "podcast-records",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "audio",
      policy: "versioned-content",
      owner: "existing-audio-downloads",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "discovery",
      policy: "temporary",
      owner: "podcast-discovery",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "transcription",
      policy: "online-only",
      owner: "transcription-jobs",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
      reason: "New provider work requires an available engine.",
    },
  ],
  commands: [
    { id: "progress", owner: "podcast-progress", mode: "delegated" },
    {
      id: "podcast.ios-position",
      owner: "ios-podcast-position",
      mode: "local",
    },
    { id: "downloads", owner: "audio-downloads", mode: "delegated" },
  ],
});
const collections = [
  "podcast-feeds",
  "podcast-episodes",
  "podcast-memberships",
] as const;
const PAGE = 50;
type Progress = CachedPodcastFeedStatePage["episodes"][number];
export type SavedPodcastEpisode = CachedPodcastEpisodeCore & {
  feed_id: number;
  preview?: Progress;
  detail?: boolean;
};
export interface LocalPodcastFeed {
  feed?: CachedPodcastFeed;
  episodes: SavedPodcastEpisode[];
  hasProvisionalEpisodes: boolean;
  totalEpisodes: number;
  isSubscribed?: boolean;
  hasMoreLocal: boolean;
  hasMoreRemote: boolean;
}
const subscriptionCheckpoint = "podcast:subscriptions";
// Keep durable membership, but retire its presentation on an authoritative
// denial for this admission, even when background preparation owns the read.
const subscriptionDenials = new WeakMap<
  LocalDataRuntime,
  { epoch: number; error: CacheReadError }
>();

export function getPodcastSubscriptionDenial(runtime: LocalDataRuntime) {
  const denial = subscriptionDenials.get(runtime);
  return denial && denial.epoch === runtime.getAdmission()?.epoch
    ? denial.error
    : null;
}

const feedCheckpoint = (feedId: number, query = "", filter = "all") =>
  JSON.stringify(["podcast:feed", feedId, query, filter]);
const membershipParent = (feedId: number, query: string, filter: string) =>
  JSON.stringify(["feed", feedId, query, filter]);
const episodeValue = (record: LocalRecord): SavedPodcastEpisode =>
  record.value as unknown as SavedPodcastEpisode;
function feedRecord(
  feed: CachedPodcastFeed,
  previous?: LocalRecord,
): LocalRecord {
  return projectedRecord(
    "podcast-feeds",
    String(feed.id),
    { ...recordObject(previous), ...feed },
    { order: feed.title, search: `${feed.title} ${feed.author ?? ""}` },
  );
}
// Feed and batch responses may arrive out of order. A later fetch is not
// evidence of a later listen, and a newer rewind is not stale progress.
function mergeProgress(
  previous: LocalRecord | undefined,
  next: Progress | undefined,
) {
  const saved = previous && episodeValue(previous).preview;
  if (
    !next ||
    (saved?.position_updated_at_ms ?? 0) > (next.position_updated_at_ms ?? 0)
  )
    return {};
  return { preview: next };
}

async function mergeEpisodes(
  context: LocalReadContext,
  episodes: CachedPodcastEpisodeCore[],
  feedId: number,
  states: Progress[] = [],
) {
  const prior = new Map(
    (
      await readRecords(
        context,
        "podcast-episodes",
        episodes.map((episode) => String(episode.id)),
      )
    ).map((row) => [row.id, row]),
  );
  const progress = new Map(states.map((state) => [state.id, state]));
  return episodes.map((episode) => {
    const previous = prior.get(String(episode.id));
    const old = recordObject(previous);
    const value = {
      ...old,
      ...episode,
      feed_id: feedId,
      ...mergeProgress(previous, progress.get(episode.id)),
    };
    return projectedRecord("podcast-episodes", String(episode.id), value, {
      parent: String(feedId),
      order: newestFirst(
        episode.published_at ?? (old?.published_at as string | undefined),
        episode.id,
      ),
      search: `${episode.title} ${episode.description ?? ""}`.slice(0, 16000),
    });
  });
}

function subscriptionFence(checkpoint: { snapshot: string | null } | null) {
  return { id: subscriptionCheckpoint, snapshot: checkpoint?.snapshot ?? null };
}

async function removeSubscription(context: LocalReadContext, feedId: string) {
  // The DELETE acknowledgement edits membership only. Retain the feed,
  // episodes and listening progress for detail reads and future subscriptions.
  for (;;) {
    const previous = await context.checkpoint(subscriptionCheckpoint);
    const ids = (previous?.cursor as { ids: string[] } | undefined)?.ids ?? [];
    try {
      await context.commit({
        origin: "remote",
        ifCheckpoint: subscriptionFence(previous),
        checkpoint: {
          id: subscriptionCheckpoint,
          recipe: 1,
          coverage: previous?.coverage ?? "partial",
          snapshot: newReadingProgressWriteId(),
          cursor: { ids: ids.filter((id) => id !== feedId) },
          synchronizedAt: previous?.synchronizedAt ?? 0,
        },
      });
      return;
    } catch (error) {
      if (!(error instanceof LocalDataError) || error.code !== "conflict")
        throw error;
    }
  }
}

export async function unsubscribePodcastFeed<T>(
  feedId: number,
  removeRemote: (feedId: number) => Promise<T>,
  request: NavigationRequest,
): Promise<T> {
  const scope = authService.getSessionScope();
  if (!scope) return removeRemote(feedId);
  const originalRuntime = getLocalDataRuntime();
  const originalAdmission = originalRuntime?.getAdmission();
  const sameAccount = authService.captureLocalAdmissionGuard();
  const path = `/api/podcast/feed/${feedId}`;
  let accepted = false;
  const unsubscribe = subscribeApiMutations((event) => {
    if (
      event.scope === scope &&
      event.method === "DELETE" &&
      event.path === path &&
      sameAccount()
    )
      accepted = true;
  });
  try {
    const result = await removeRemote(feedId);
    accepted = true;
    return result;
  } finally {
    unsubscribe();
    const runtime = getLocalDataRuntime();
    // The authenticated transport publishes the acknowledgment before decoding
    // the DELETE body. Local activation may still be settling at that point.
    if (
      accepted &&
      sameAccount() &&
      runtime &&
      (!originalRuntime || originalRuntime === runtime)
    ) {
      await commitSubscriptionRemoval(
        runtime,
        scope,
        feedId,
        request,
        (epoch) =>
          sameAccount() &&
          getLocalDataRuntime() === runtime &&
          runtime.getAdmission()?.epoch === epoch &&
          (originalAdmission?.scope !== scope ||
            originalAdmission.epoch === epoch),
      );
    }
  }
}

async function commitSubscriptionRemoval(
  runtime: LocalDataRuntime,
  scope: string,
  feedId: number,
  request: NavigationRequest,
  isCurrent: (epoch: number) => boolean,
) {
  let epoch: number | undefined;
  try {
    const context = await runtime.context();
    const admission = runtime.getAdmission();
    if (
      context.signal.aborted ||
      context.scope !== scope ||
      admission?.scope !== scope ||
      !isCurrent(admission.epoch)
    )
      return;
    epoch = admission.epoch;
    await removeSubscription(context, String(feedId));
  } catch (error) {
    reportSharedActionFailure(error, {
      operation: "podcast.subscriptions.removeLocal",
      severity: "warning",
    });
  }
  if (epoch === undefined || !isCurrent(epoch)) return;
  const admittedEpoch = epoch;
  const subscriptions = podcastSubscriptionsLocalResource(request, runtime);
  const previousRead = runtime.requestResourceRefresh(subscriptions);
  void Promise.resolve(previousRead)
    .catch(() => undefined)
    .then(() => {
      if (isCurrent(admittedEpoch) && runtime.canSynchronize())
        return runtime.synchronize(subscriptions, true);
    })
    .catch(() => undefined);
}

export async function synchronizePodcastSubscriptions(
  context: LocalReadContext,
  request: NavigationRequest,
) {
  const fence = subscriptionFence(
    await context.checkpoint(subscriptionCheckpoint),
  );
  const { json, snapshot } = await requestLocalJson(
    context,
    request,
    "/api/podcast/feeds",
  );
  const feeds = projectPodcastSubscriptions(json);
  // Stage large subscriptions in bounded chunks. The last rows and the
  // membership that admits them share one fenced commit, including an empty list.
  let finalRows: LocalRecord[] = [];
  for (let index = 0; index < feeds.length; index += 100) {
    const batch = feeds.slice(index, index + 100);
    const previous = new Map(
      (
        await readRecords(
          context,
          "podcast-feeds",
          batch.map((feed) => String(feed.id)),
        )
      ).map((row) => [row.id, row]),
    );
    const rows = batch.map((feed) =>
      feedRecord(feed, previous.get(String(feed.id))),
    );
    if (index + batch.length === feeds.length) finalRows = rows;
    else await context.commit({ origin: "remote", upserts: rows });
  }
  try {
    await publishMembershipPage(
      context,
      finalRows,
      {
        id: subscriptionCheckpoint,
        recipe: 1,
        coverage: "complete",
        snapshot: snapshot ?? newReadingProgressWriteId(),
        cursor: { ids: feeds.map((feed) => String(feed.id)) },
        synchronizedAt: Date.now(),
      },
      fence,
    );
    return true;
  } catch (error) {
    // A subscription acknowledgement superseded this acquisition. Its refresh
    // starts a fresh read after this one settles.
    if (!(error instanceof LocalDataError) || error.code !== "conflict")
      throw error;
    return false;
  }
}
export function podcastSubscriptionsLocalResource(
  request: NavigationRequest,
  runtime?: LocalDataRuntime,
): LocalResource<CachedPodcastFeed[]> {
  let feedIds: Set<string> | undefined;
  return {
    feature: "podcast",
    id: subscriptionCheckpoint,
    collections: ["podcast-feeds"],
    checkpoints: [subscriptionCheckpoint],
    shouldReread: (change) =>
      change.records === undefined ||
      Boolean(change.checkpoints?.includes(subscriptionCheckpoint)) ||
      change.records.some(
        (row) =>
          row.collection === "podcast-feeds" &&
          (feedIds === undefined || feedIds.has(row.id)),
      ),
    async read(context) {
      // A failed compound read must not leave dependencies narrowed to an old
      // membership. Keep subsequent record notifications conservative.
      feedIds = undefined;
      const { checkpoint, records } = await readCheckpointRecords(
        context,
        subscriptionCheckpoint,
        "podcast-feeds",
      );
      if (checkpoint?.coverage !== "complete") {
        feedIds = new Set();
        return { complete: false };
      }
      const ids = (checkpoint.cursor as { ids: string[] }).ids;
      feedIds = new Set(ids);
      const rows = new Map(
        records.map((row) => [
          row.id,
          row.value as unknown as CachedPodcastFeed,
        ]),
      );
      return {
        data: ids.flatMap((id) => (rows.has(id) ? [rows.get(id)!] : [])),
        complete: rows.size === ids.length,
      };
    },
    async synchronize(context) {
      const epoch = runtime?.getAdmission()?.epoch;
      const isCurrent = () =>
        epoch !== undefined &&
        runtime?.getAdmission()?.epoch === epoch &&
        !context.signal.aborted;
      try {
        const published = await synchronizePodcastSubscriptions(
          context,
          request,
        );
        if (runtime && published && isCurrent())
          subscriptionDenials.delete(runtime);
      } catch (error) {
        if (
          runtime &&
          epoch !== undefined &&
          isCurrent() &&
          error instanceof CacheReadError &&
          (error.code === "unauthorized" ||
            error.code === "forbidden" ||
            error.code === "not-found")
        ) {
          subscriptionDenials.set(runtime, { epoch, error });
        }
        throw error;
      }
    },
  };
}

/** One serialized bounded acquisition. The cursor is committed with the same
 * records. Existing rows survive failures and offset overlap never removes them. */
export async function synchronizePodcastFeed(
  context: LocalReadContext,
  request: NavigationRequest,
  feedId: number,
  options: {
    query?: string;
    filter?: PodcastEpisodeProgressFilter;
    head?: boolean;
  } = {},
): Promise<boolean> {
  const query = options.query?.trim() ?? "",
    filter = options.filter ?? "all";
  const id = feedCheckpoint(feedId, query, filter),
    checkpoint = await context.checkpoint(id);
  const previous = checkpoint?.cursor as
    { offset?: number; total?: number } | undefined;
  const offset =
    options.head || checkpoint?.coverage === "complete"
      ? 0
      : (previous?.offset ?? 0);
  const params = new URLSearchParams({
    limit: String(PAGE),
    offset: String(offset),
  });
  if (query) params.set("q", query);
  if (filter !== "all") params.set("progress_filter", filter);
  // Keep publication outside the race: an adapter can ignore cancellation.
  const { json, snapshot } = await runWithRequestDeadline(
    (signal) =>
      requestLocalJson(
        { ...context, signal },
        request,
        `/api/podcast/feed/${feedId}?${params}`,
      ),
    10_000,
    context.signal,
  );
  const projection = {
    feedId,
    pageSize: PAGE,
    offset,
    index: Math.floor(offset / PAGE),
    locale: "en-US",
    query,
    progressFilter: filter,
  };
  const page = projectPodcastFeedPage(json, projection);
  let state: CachedPodcastFeedStatePage | undefined;
  try {
    state = projectPodcastFeedStatePage(json, projection);
  } catch {
    /* Optional state is unknown, never zero. */
  }
  const records = await mergeEpisodes(
    context,
    page.episodes,
    feedId,
    state?.episodes,
  );
  records.push(
    feedRecord(
      page.feed,
      await readRecord(context, "podcast-feeds", String(feedId)),
    ),
  );
  const parent = membershipParent(feedId, query, filter);
  for (const episode of page.episodes)
    records.push(
      projectedRecord(
        "podcast-memberships",
        `${parent}:${episode.id}`,
        { episodeId: String(episode.id) },
        {
          parent,
          order: newestFirst(episode.published_at, episode.id),
          search: `${episode.title} ${episode.description ?? ""}`.slice(
            0,
            16000,
          ),
        },
      ),
    );
  const received = offset + page.episodes.length;
  const next =
    options.head && previous?.total === page.total_episodes
      ? Math.max(received, previous.offset ?? 0)
      : received;
  const hasMore = page.episodes.length > 0 && next < page.total_episodes;
  await context.commit({
    origin: "remote",
    upserts: records,
    checkpoint: {
      id,
      recipe: 1,
      cursor: {
        offset: next,
        total: page.total_episodes,
        ...(state ? { subscribed: state.is_subscribed } : {}),
      },
      coverage: hasMore ? "partial" : "complete",
      snapshot,
      synchronizedAt: Date.now(),
    },
  });
  return hasMore;
}
export function podcastFeedLocalResource(
  request: NavigationRequest,
  options: {
    feedId: number;
    query: string;
    filter: PodcastEpisodeProgressFilter;
    limit: number;
  },
): LocalResource<LocalPodcastFeed> {
  const { feedId, query, filter, limit } = options;
  if (
    !Number.isSafeInteger(feedId) ||
    feedId < 1 ||
    query.length > 256 ||
    !["all", "unfinished", "finished"].includes(filter)
  )
    throw new LocalDataError("invalid-data");
  const checkpointId = feedCheckpoint(feedId, query, filter);
  const checkpoints = [checkpointId, feedCheckpoint(feedId)];
  const parent = membershipParent(feedId, query, filter);
  return {
    feature: "podcast",
    id: checkpointId,
    queryKey: `${checkpointId}:${limit}`,
    collections,
    checkpoints,
    recordIds: { "podcast-feeds": [String(feedId)] },
    shouldReread: (change) =>
      change.records === undefined ||
      Boolean(change.checkpoints?.some((id) => checkpoints.includes(id))) ||
      change.records.some(
        (row) =>
          (row.collection === "podcast-feeds" && row.id === String(feedId)) ||
          // Episode IDs do not encode their feed. Keep row-only additions and
          // removals observable, including items outside the current window.
          row.collection === "podcast-episodes" ||
          (filter !== "all" &&
            row.collection === "podcast-memberships" &&
            row.id.startsWith(`${parent}:`)),
      ),
    async read(context) {
      const feed = await readRecord(context, "podcast-feeds", String(feedId));
      const marker = await context.checkpoint(checkpointId);
      const cursor = marker?.cursor as
        { total?: number; subscribed?: boolean } | undefined;
      const provisional = filter !== "all" && !marker;
      let records: LocalRecord[], hasMore: boolean;
      if (filter === "all" || provisional) {
        const window = await readLocalWindow(
          context,
          {
            collection: "podcast-episodes",
            parent: String(feedId),
            search: query,
          },
          limit,
        );
        // Preview only explicit progress in this bounded feed window. Never
        // persist inferred membership or mix it into an acquired filter.
        records = provisional
          ? window.records.filter(
              (row) =>
                episodeValue(row).preview?.is_finished ===
                (filter === "finished"),
            )
          : window.records;
        hasMore = window.hasMore;
      } else if (marker?.coverage === "complete" && cursor?.total === 0) {
        records = [];
        hasMore = false;
      } else {
        // Only an authoritative membership query can classify unknown progress.
        const window = await readLocalWindow(
          context,
          {
            collection: "podcast-memberships",
            parent: membershipParent(feedId, query, filter),
          },
          limit,
        );
        const ids = window.records.map(
          (row) => (row.value as { episodeId: string }).episodeId,
        );
        const byId = new Map(
          (await readRecords(context, "podcast-episodes", ids)).map((row) => [
            row.id,
            row,
          ]),
        );
        records = ids
          .flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
          .filter((row) => {
            const preview = episodeValue(row).preview;
            return !preview || preview.is_finished === (filter === "finished");
          });
        hasMore = window.hasMore;
      }
      if (!feed && !records.length && !marker) return { complete: false };
      return {
        data: {
          feed: feed?.value as unknown as CachedPodcastFeed | undefined,
          episodes: records.map(episodeValue),
          hasProvisionalEpisodes: provisional && records.length > 0,
          totalEpisodes: cursor?.total ?? records.length,
          isSubscribed: cursor?.subscribed,
          hasMoreLocal: hasMore,
          // Until the filtered head arrives there is no remote next offset.
          hasMoreRemote: !provisional && marker?.coverage !== "complete",
        },
        complete: marker?.coverage === "complete" && !hasMore,
      };
    },
    synchronize: async (context) => {
      await synchronizePodcastFeed(context, request, feedId, {
        query,
        filter,
        head: true,
      });
    },
  };
}

export function registerPodcastPreparation(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
) {
  registerIosPodcastPositionReplay(runtime);
  const removeIngestion = bindPodcastRecordIngestion(() => {
    const admission = runtime.getAdmission();
    const context = runtime.context();
    void context.catch(() => undefined);
    return async (items) => {
      if (!admission || runtime.getAdmission()?.epoch !== admission.epoch)
        return;
      await ingestPodcastRecords(await context, items);
    };
  });
  const recent = podcastRecentlyPlayedLocalResource(request);
  async function prepareMetadata<T>(
    context: LocalReadContext,
    resource: LocalResource<T>,
  ) {
    await prepareResource(
      context,
      `podcast:prepare:${resource.id}`,
      await preparationRevision(context, "podcast", resource.id),
      async () => {
        await runtime.synchronize(resource, true);
        return (await resource.read(context)).complete;
      },
      BACKGROUND_PREPARATION_REFRESH_MS,
    );
  }
  const removeRecent = runtime.registerRecipe({
    id: recent.id,
    feature: "podcast",
    kind: "metadata",
    run: async (context) => {
      await prepareMetadata(context, recent);
      return false;
    },
  });
  const subscriptions = podcastSubscriptionsLocalResource(request, runtime);
  let disposed = false;
  const removeMutationRefresh = subscribeApiMutations((event) => {
    const admission = runtime.getAdmission();
    if (!admission || admission.scope !== event.scope) return;
    const removedFeed =
      event.method === "DELETE"
        ? /^\/api\/podcast\/feed\/(\d+)$/.exec(event.path)?.[1]
        : undefined;
    const completedEpisode =
      event.method === "POST" &&
      /^\/api\/podcast\/episode\/\d+\/position\/completion-sync$/.test(
        event.path,
      );
    if (!removedFeed && !completedEpisode) return;
    const isCurrent = () =>
      !disposed && runtime.getAdmission()?.epoch === admission.epoch;
    if (completedEpisode) runtime.requestRefresh(["podcast"]);
    else runtime.requestResourceRefresh(recent);
    // Yield past the other mutation subscribers before acquiring snapshots.
    void Promise.resolve()
      .then(() => {
        if (isCurrent() && runtime.canSynchronize())
          return runtime.synchronize(recent, true);
      })
      .catch(() => undefined);
  });
  const removeSubscriptions = runtime.registerRecipe({
    id: "podcast:subscriptions",
    feature: "podcast",
    kind: "metadata",
    run: async (context) => {
      await prepareMetadata(context, subscriptions);
      return false;
    },
  });
  const removeFeeds = runtime.registerRecipe({
    id: "podcast:recent-catalog",
    feature: "podcast",
    kind: "metadata",
    run: async (context) => {
      const checkpoint = await context.checkpoint(subscriptionCheckpoint);
      if (!checkpoint) return false;
      const ids = (checkpoint.cursor as { ids: string[] }).ids;
      if (!ids.length) return false;
      const saved = await context.checkpoint("podcast:prepare-feeds");
      const index =
        Number((saved?.cursor as { index?: number } | undefined)?.index ?? 0) %
        ids.length;
      const feedId = Number(ids[index]);
      const resource = podcastFeedLocalResource(request, {
        feedId,
        query: "",
        filter: "all",
        limit: PAGE,
      });
      // Scan ownership survives failures independently from one feed's freshness.
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "podcast:prepare-feeds",
          recipe: 1,
          cursor: { index: (index + 1) % ids.length },
          coverage: "partial",
          snapshot: checkpoint.snapshot,
          synchronizedAt: Date.now(),
        },
      });
      await prepareResource(
        context,
        `podcast:prepare-head:${feedId}`,
        await preparationRevision(context, "podcast", String(feedId)),
        async () => {
          await runtime.synchronize(resource, true);
          // Only the bounded head is prepared here; older pages keep their own cursor.
          return Boolean(await context.checkpoint(feedCheckpoint(feedId)));
        },
        BACKGROUND_PREPARATION_REFRESH_MS,
      );
      return index + 1 < ids.length;
    },
  });
  return () => {
    disposed = true;
    removeMutationRefresh();
    removeRecent();
    removeIngestion();
    removeSubscriptions();
    removeFeeds();
  };
}

export async function ingestPodcastRecords(
  context: LocalReadContext,
  items: PodcastRecordInput[],
) {
  // Batch/detail/history/favorite paths merge through the same entity projection.
  // A summary cannot replace fuller fields with absence, or imply missing progress.
  for (let start = 0; start < items.length; start += 50) {
    const records: LocalRecord[] = [];
    for (const item of items.slice(start, start + 50)) {
      const prior = await readRecord(
        context,
        "podcast-episodes",
        String(item.episode.id),
      );
      const old = recordObject(prior);
      const previousFeed = await readRecord(
        context,
        "podcast-feeds",
        String(item.feed.id),
      );
      const page = projectPodcastFeedPage(
        {
          feed: { ...recordObject(previousFeed), ...item.feed },
          total_episodes: 1,
          episodes: [
            {
              ...old,
              ...item.episode,
              guid: item.episode.guid ?? old?.guid ?? String(item.episode.id),
            },
          ],
        },
        {
          feedId: item.feed.id,
          pageSize: 1,
          offset: 0,
          index: 0,
          locale: "en-US",
        },
      );
      const progress = item.episode.position_seconds;
      const observedAt = item.episode.position_updated_at_ms;
      const preview =
        typeof progress === "number" &&
        Number.isFinite(progress) &&
        progress >= 0 &&
        typeof item.episode.is_finished === "boolean"
          ? {
              id: item.episode.id,
              position_seconds: progress,
              ...(observedAt &&
              Number.isSafeInteger(observedAt) &&
              observedAt > 0
                ? { position_updated_at_ms: observedAt }
                : {}),
              is_finished: item.episode.is_finished,
              ...(typeof item.episode.progress_percent === "number"
                ? { progress_percent: item.episode.progress_percent }
                : {}),
            }
          : undefined;
      const episode = page.episodes[0];
      const feedIndex = records.findIndex(
        (row) =>
          row.collection === "podcast-feeds" && row.id === String(page.feed.id),
      );
      const feed = feedRecord(page.feed, previousFeed);
      if (feedIndex < 0) records.push(feed);
      else records[feedIndex] = feed;
      records.push(
        projectedRecord(
          "podcast-episodes",
          String(episode.id),
          {
            ...old,
            ...episode,
            feed_id: item.feed.id,
            ...mergeProgress(prior, preview),
            ...(item.episode.guid && item.episode.audio_url
              ? { detail: true }
              : {}),
          },
          {
            parent: String(item.feed.id),
            order: newestFirst(episode.published_at, episode.id),
            search: `${episode.title} ${episode.description ?? ""}`.slice(
              0,
              16000,
            ),
          },
        ),
      );
    }
    await context.commit({ origin: "remote", upserts: records });
  }
}

export function podcastEpisodeLocalResource(
  episodeId: number,
): LocalResource<SavedPodcastEpisode> {
  return {
    feature: "podcast",
    id: `podcast:episode:${episodeId}`,
    collections: ["podcast-episodes"],
    checkpoints: [],
    recordIds: { "podcast-episodes": [String(episodeId)] },
    async read(context) {
      const row = await readRecord(
        context,
        "podcast-episodes",
        String(episodeId),
      );
      return {
        data: row ? episodeValue(row) : undefined,
        complete: Boolean(row && episodeValue(row).detail),
      };
    },
    async synchronize(context) {
      const items = await podcastApi.getEpisodesBatch([episodeId]);
      if (!items.length) throw new LocalDataError("invalid-data");
      await ingestPodcastRecords(context, items);
    },
  };
}
