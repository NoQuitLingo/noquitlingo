import type { ClientReadCache } from "../../clientCache/clientReadCache";
import type { ChapterDeliveryTransport } from "../../clientCache/chapterDelivery";
import { CacheReadError } from "../../clientCache/errors";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import { readingCoreResource } from "../../clientCache/resources/readingCore";
import { LocalDataError, type LocalReadContext } from "../contracts";
import { localInputDigest } from "../identity";
import { projectedRecord } from "../records";
import type { LocalImageOwner } from "./images";

export interface ReadingMaterialOwner {
  cache: ClientReadCache;
  request: NavigationRequest;
  delivery?: ChapterDeliveryTransport;
  images?: LocalImageOwner;
}

interface MaterialCursor {
  sourceId: string;
  includeSentences: boolean;
  textReady: boolean;
  assetsReady: boolean;
  images: number;
  failures: number;
  retryAt: number;
  blocked?: boolean;
}

export const readingMaterialCheckpoint = (
  sourceId: string,
  includeSentences: boolean,
) =>
  `reading:material:${localInputDigest(JSON.stringify([sourceId, includeSentences]))}`;

/** One chapter representation and at most two image acquisitions per turn.
 * Checkpoints are preparation observations; opening content still rechecks its
 * owner because byte-budget eviction can happen after a successful preparation.
 */
export async function prepareReadingMaterial(
  context: LocalReadContext,
  owner: ReadingMaterialOwner,
  sourceId: string,
  revision: string,
  includeSentences: boolean,
): Promise<{ attempted: boolean; ready: boolean }> {
  const id = readingMaterialCheckpoint(sourceId, includeSentences);
  const checkpoint = await context.checkpoint(id);
  const previous =
    checkpoint?.snapshot === revision
      ? (checkpoint.cursor as unknown as MaterialCursor)
      : undefined;
  if (
    !context.refreshRequested &&
    (previous?.blocked || (previous?.retryAt ?? 0) > Date.now())
  ) {
    return { attempted: false, ready: checkpoint?.coverage === "complete" };
  }
  if (owner.cache.getScope() !== context.scope || context.signal.aborted) {
    throw new LocalDataError("retired");
  }

  let textReady = false;
  let assetsReady = false;
  let prepared = 0;
  let failures = 0;
  let blocked = false;
  try {
    const resource = readingCoreResource(owner.request, {
      sourceId,
      locale: "en-US",
      includeSentences,
      delivery: owner.delivery,
    });
    // Preparation needs the actual persistence attempt to settle before checking
    // retention. Normal read() deliberately publishes before optional writes.
    // prefetch() also preserves terminal failures for the preparation checkpoint.
    await owner.cache.prefetch(resource, { signal: context.signal });
    // A settled attempt is not proof of a retained, committed representation.
    const saved = await owner.cache.read(resource, {
      cacheOnly: true,
      signal: context.signal,
    });
    if (!saved.retained) throw new LocalDataError("missing");
    if (
      (saved.data.metadata.artifact_key ??
        saved.data.metadata.document_revision) !== revision
    ) {
      throw new LocalDataError("conflict");
    }
    textReady = true;
    const imageBlocks = saved.data.blocks.filter(
      (block) => block.type === "image",
    );
    const paths = [
      ...new Set(
        imageBlocks.flatMap((block) =>
          block.image_path ? [block.image_path] : [],
        ),
      ),
    ];
    const hints = saved.data.metadata.image_delivery_urls as
      Record<string, string> | undefined;
    const prepareImage = async (path: string, localOnly = false) => {
      const uri = hints?.[path];
      return (
        !!uri &&
        !!owner.images &&
        (await owner.images.prepare(uri, "pages", context.signal, undefined, {
          localOnly,
        }))
      );
    };
    if (imageBlocks.some((block) => !block.image_path))
      throw new LocalDataError("missing");
    prepared =
      previous?.textReady && !previous.assetsReady
        ? Math.min(previous.images, paths.length)
        : 0;
    for (const path of paths.slice(prepared, prepared + 2)) {
      if (!(await prepareImage(path))) throw new LocalDataError("missing");
      prepared++;
    }
    assetsReady = prepared === paths.length;
    if (assetsReady) {
      // Earlier pages may have been evicted while later pages were acquired.
      // Reopen without downloads before claiming the whole chapter ready.
      for (let index = 0; index < paths.length; index++) {
        // A missing cache-only read may throw instead of returning false. Keep
        // the repair cursor on that page in either case.
        prepared = index;
        if (!(await prepareImage(paths[index], true)))
          throw new LocalDataError("missing");
        prepared = index + 1;
      }
    }
  } catch (error) {
    if (
      context.signal.aborted ||
      (error instanceof LocalDataError && error.code === "retired") ||
      (error instanceof CacheReadError && error.code === "obsolete")
    )
      throw error;
    assetsReady = false;
    blocked =
      error instanceof CacheReadError &&
      [
        "unauthorized",
        "forbidden",
        "not-found",
        "revision-changed",
        "delivery-terminal",
      ].includes(error.code);
    failures = Math.min(8, (previous?.failures ?? 0) + 1);
  }
  const cursor: MaterialCursor = {
    sourceId,
    includeSentences,
    textReady,
    assetsReady,
    images: prepared,
    failures,
    blocked,
    retryAt:
      Date.now() +
      (failures
        ? Math.min(300_000, 2000 * 2 ** failures)
        : assetsReady
          ? 300_000
          : 0),
  };
  // Do not swallow checkpoint failures or publish an in-memory success.
  await context.commit({
    origin: "remote",
    upserts: textReady
      ? [
          projectedRecord(
            "open-targets",
            `reading:prepared:${sourceId}`,
            { sourceId },
            {
              parent: "reading:prepared",
              revision,
              order: String(8_640_000_000_000_000 - Date.now()),
            },
          ),
        ]
      : [],
    checkpoint: {
      id,
      recipe: 1,
      snapshot: revision,
      cursor: { ...cursor },
      coverage: assetsReady ? "complete" : "partial",
      synchronizedAt: Date.now(),
    },
  });
  return { attempted: true, ready: assetsReady };
}
