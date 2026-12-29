import type {
  MediaReadCache,
  MediaResource,
} from "../../clientCache/media/mediaReadCache";
import { CacheReadError } from "../../clientCache/errors";
import type { LocalReadContext } from "../contracts";
import { localInputDigest } from "../identity";
import {
  BACKGROUND_PREPARATION_REFRESH_MS,
  prepareResource,
} from "../preparation";
import { readRecord } from "../records";
import type { LocalDataRuntime } from "../runtime";
import { localCheckpointIds } from "../validation";
import { getPodcastSubscriptionDenial } from "./podcast";

export interface LocalImageOwner {
  prepare(
    uri: string,
    kind: "covers" | "pages",
    signal: AbortSignal,
    version?: string,
    options?: { localOnly?: boolean },
  ): Promise<boolean>;
}
export function localImageOwner(options: {
  cache: (kind: "covers" | "pages") => MediaReadCache;
  resource: (
    uri: string,
    kind: "covers" | "pages",
    version?: string,
  ) => Promise<MediaResource | null>;
}): LocalImageOwner {
  return {
    async prepare(uri, kind, signal, version, preparation) {
      const resource = await options.resource(uri, kind, version);
      if (!resource || signal.aborted) return false;
      const cache = options.cache(kind);
      if (!preparation?.localOnly) {
        const fetched = await cache.read(resource, { signal });
        fetched.file?.release();
        if (fetched.transient || signal.aborted) return false;
      }
      const stored = await cache.read(resource, { cacheOnly: true, signal });
      const ready = !!stored.file && !stored.transient;
      stored.file?.release();
      return ready;
    },
  };
}

interface ThumbnailSource {
  artwork?: { thumbnail_url?: string; image_url?: string; version?: string };
  cover?: { thumbnail_url?: string; version?: string };
  image_url?: string;
  cover_url?: string;
}

async function prepareThumbnail(
  context: LocalReadContext,
  images: LocalImageOwner,
  row: ThumbnailSource,
  owner: "library" | "podcast",
) {
  const artwork = row.artwork ?? row.cover;
  const uri = artwork?.thumbnail_url ?? row.cover_url ?? row.image_url;
  if (!uri) return false;
  const result = await prepareResource(
    context,
    `library:thumbnail:${localInputDigest(uri)}`,
    artwork?.version ?? "unversioned",
    async () => {
      const args = [uri, "covers", context.signal, artwork?.version] as const;
      // A sync should fill gaps, not revalidate the entire offline collection.
      // Mounted podcast rows still use the normal conditional read policy.
      if (
        owner === "podcast" &&
        (await images.prepare(...args, { localOnly: true }))
      )
        return true;
      if (!(await images.prepare(...args)))
        throw new CacheReadError("unavailable");
      return true;
    },
    owner === "podcast" ? BACKGROUND_PREPARATION_REFRESH_MS : 0,
  );
  return result.attempted;
}

const RECENT_EPISODES_PER_FEED = 5;
const SUBSCRIPTIONS = "podcast:subscriptions";

/** Only synchronized subscriptions and feed updates create work. Retained
 * history (including unsubscribed feeds) is not a prefetch list. */
function registerPodcastThumbnails(
  runtime: LocalDataRuntime,
  images: LocalImageOwner,
) {
  const id = "podcast:thumbnails";
  // Feed ID -> next position (0 = show cover). A new feed head supersedes
  // unfinished work; never queue episode payloads or cross account changes.
  const pending = new Map<string, number>();
  let epoch = runtime.getAdmission()?.epoch;
  let subscriptionsChanged = false;
  const unsubscribe = runtime.subscribe((change) => {
    const current = runtime.getAdmission()?.epoch;
    if (epoch !== current) {
      epoch = current;
      pending.clear();
      subscriptionsChanged = false;
    }
    if (change?.kind !== "commit") return;
    if (change.checkpoints?.includes(SUBSCRIPTIONS)) {
      // Large subscriptions are staged in chunks; only the final checkpoint
      // publishes the entire membership, not just the last chunk of feeds.
      subscriptionsChanged = true;
    } else if (change.collections.includes("podcast-feeds")) {
      for (const row of change.records ?? [])
        if (row.collection === "podcast-feeds") pending.set(row.id, 0);
    } else return;
    if (subscriptionsChanged || pending.size) runtime.requestRecipeRefresh(id);
  });
  const unregister = runtime.registerRecipe({
    id,
    feature: "podcast",
    kind: "asset",
    async run(context) {
      if (!subscriptionsChanged && !pending.size) return false;
      const membership = await context.checkpoint(SUBSCRIPTIONS);
      if (
        membership?.coverage !== "complete" ||
        getPodcastSubscriptionDenial(runtime)
      )
        return false;
      const subscribed = localCheckpointIds(membership);
      if (subscriptionsChanged) {
        subscriptionsChanged = false;
        pending.clear();
        for (const feedId of subscribed) pending.set(feedId, 0);
      }
      const next = pending.entries().next().value;
      if (!next) return false;
      const [feedId, start] = next;
      pending.delete(feedId);
      if (!subscribed.includes(feedId)) return pending.size > 0;

      const feed = (await readRecord(context, "podcast-feeds", feedId))
        ?.value as ThumbnailSource | undefined;
      if (!feed) return pending.size > 0;
      const episodes = await context.query({
        collection: "podcast-episodes",
        parent: feedId,
        limit: RECENT_EPISODES_PER_FEED,
      });
      const feedSource = feed.artwork?.image_url ?? feed.image_url;
      for (let i = start; i <= episodes.records.length; i++) {
        const row =
          i === 0 ? feed : (episodes.records[i - 1].value as ThumbnailSource);
        // Match the list's feed fallback even when the proxy URLs differ.
        if (
          i > 0 &&
          feedSource &&
          (row.artwork?.image_url ?? row.image_url) === feedSource
        )
          continue;
        if (!(await prepareThumbnail(context, images, row, "podcast")))
          continue;
        // One acquisition per turn. Advance even on failure, without
        // overwriting a newer head that arrived during this request.
        if (
          i < episodes.records.length &&
          !context.signal.aborted &&
          !pending.has(feedId)
        )
          pending.set(feedId, i + 1);
        break;
      }
      return pending.size > 0;
    },
  });
  return () => {
    unsubscribe();
    unregister();
  };
}

export function registerThumbnailPreparation(
  runtime: LocalDataRuntime,
  images: LocalImageOwner,
) {
  const removePodcast = registerPodcastThumbnails(runtime, images);
  const removeLibrary = runtime.registerRecipe({
    id: "library:thumbnails",
    feature: "library",
    kind: "asset",
    run: async (context) => {
      const checkpoint = await context.checkpoint("library:thumbnails");
      // The old recipe also stored feed and episode cursors in this slot.
      const after =
        checkpoint?.recipe === 2
          ? (checkpoint.cursor as { order: string; id: string } | null)
          : null;
      const page = await context.query({
        collection: "library-items",
        limit: 1,
        after: after ?? undefined,
      });
      // Scheduling progress is independent of acquisition success: a missing
      // cover must not monopolize the scan, including after owner restart.
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "library:thumbnails",
          recipe: 2,
          cursor: page.next
            ? { order: page.next.order, id: page.next.id }
            : null,
          coverage: "partial",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
      const row = page.records[0]?.value as ThumbnailSource | undefined;
      if (row) await prepareThumbnail(context, images, row, "library");
      return !!page.next;
    },
  });
  return () => {
    removePodcast();
    removeLibrary();
  };
}
