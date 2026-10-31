import type {
  MediaReadCache,
  MediaResource,
} from "../../clientCache/media/mediaReadCache";
import type { LocalCursor, LocalCollection } from "../contracts";
import { CacheReadError } from "../../clientCache/errors";
import { localInputDigest } from "../identity";
import { prepareResource } from "../preparation";
import type { LocalDataRuntime } from "../runtime";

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
/** One small thumbnail per turn, rotating across all saved metadata. Uses the
 * same transport/cache as mounted cells and never spends the audio budget. */
export function registerThumbnailPreparation(
  runtime: LocalDataRuntime,
  images: LocalImageOwner,
) {
  const families: LocalCollection[] = [
    "podcast-feeds",
    "podcast-episodes",
    "library-items",
  ];
  return runtime.registerRecipe({
    id: "library:thumbnails",
    feature: "library",
    kind: "asset",
    run: async (context) => {
      const checkpoint = await context.checkpoint("library:thumbnails");
      const cursor = checkpoint?.cursor as
        { family?: number; after?: LocalCursor | null } | undefined;
      const family = cursor?.family ?? 0;
      const page = await context.query({
        collection: families[family],
        limit: 1,
        // Checkpoints persist a terminal cursor as null, not a query cursor.
        after: cursor?.after ?? undefined,
      });
      const row = page.records[0]?.value as
        | {
            artwork?: { thumbnail_url?: string; version?: string };
            cover?: { thumbnail_url?: string; version?: string };
            image_url?: string;
            cover_url?: string;
          }
        | undefined;
      const artwork = row?.artwork ?? row?.cover;
      const uri = artwork?.thumbnail_url ?? row?.cover_url ?? row?.image_url;
      // Scheduling progress is independent of acquisition success: a missing
      // cover must not monopolize the scan, including after owner restart.
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "library:thumbnails",
          recipe: 1,
          cursor: {
            family: page.next ? family : (family + 1) % families.length,
            after: page.next
              ? { order: page.next.order, id: page.next.id }
              : null,
          },
          coverage: "partial",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
      if (uri) {
        await prepareResource(
          context,
          `library:thumbnail:${localInputDigest(uri)}`,
          artwork?.version ?? "unversioned",
          async () => {
            const ready = await images.prepare(
              uri,
              "covers",
              context.signal,
              artwork?.version,
            );
            if (!ready) throw new CacheReadError("unavailable");
            return true;
          },
        );
      }
      return !!page.next || family + 1 < families.length;
    },
  });
}
