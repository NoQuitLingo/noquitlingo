import { contentProgressApi, runWithRequestDeadline } from "@lumoralingo/api";
import { CacheReadError } from "../clientCache/errors";
import {
  acknowledgeReadingBookmark,
  assertReadingBookmarkResolution,
  observeReadingBookmark,
  readReadingBookmark,
  recoverReadingBookmarkConfirmation,
  stageReadingBookmark,
  type ReadingBookmarkOwner,
  type ReadingBookmarkSnapshot,
} from "./readingBookmarkStore";
import { readReadingProgressOutbox } from "./readingProgressOutbox";
import { createReadingProgressPreparer } from "./readingProgressPreparation";
import {
  replayReadingProgressReceipt,
  type ReadingProgressReplayOptions,
} from "./readingProgressReplay";

export type ReadingBookmarkTransport = Pick<
  ReadingProgressReplayOptions,
  "resolve" | "send"
>;
export const readingBookmarkTransport: ReadingBookmarkTransport = {
  resolve: (request, signal) =>
    contentProgressApi.resolveReadingProgress(request, { signal }),
  send: (request, signal) =>
    contentProgressApi.replayReadingProgress(request, { signal }),
};
export class ReadingBookmarkLocalFailure extends Error {
  constructor() {
    super("Reading bookmark storage unavailable");
  }
}
export async function readingBookmarkDisk<T>(
  owner: ReadingBookmarkOwner,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (owner.signal.aborted || !owner.binding.isCurrent())
      throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    throw new ReadingBookmarkLocalFailure();
  }
}
export function resolveReadingBookmark(
  owner: ReadingBookmarkOwner,
  bookmark: ReadingBookmarkSnapshot | null,
  transport = readingBookmarkTransport,
) {
  const check = () => {
    if (owner.signal.aborted || !owner.binding.isCurrent())
      throw new CacheReadError("obsolete");
  };
  check();
  return runWithRequestDeadline(
    async (signal) => {
      const result = await transport.resolve(
        {
          source_type: owner.identity.sourceType,
          source_id: owner.identity.sourceId,
          anchor: bookmark?.value.anchor ?? {
            kind: owner.identity.kind,
            index: 0,
          },
        },
        signal,
      );
      check();
      if (!owner.identity.documentRevision || !result.document_revision)
        throw new CacheReadError("unavailable");
      try {
        assertReadingBookmarkResolution(owner.identity, result);
      } catch {
        throw new CacheReadError("revision-changed");
      }
      return result;
    },
    15_000,
    owner.signal,
  );
}
/** Reuse the frozen Reading outbox. Never obtain a new basis to retry an unknown
 * outcome, and never replace that receipt just because navigation has moved on. */
export async function syncReadingBookmark(
  owner: ReadingBookmarkOwner,
  transport = readingBookmarkTransport,
) {
  const disk = <T>(work: () => Promise<T>) => readingBookmarkDisk(owner, work);
  await disk(() => recoverReadingBookmarkConfirmation(owner));
  // One ancestor plus the latest desired position. A concurrent new save requests
  // another pass in the lifecycle owner, rather than an unbounded network loop.
  for (let pass = 0; pass < 3; pass++) {
    if (owner.signal.aborted || !owner.binding.isCurrent())
      throw new CacheReadError("obsolete");
    const branch = await disk(() => readReadingBookmark(owner));
    if (branch?.value.alternatives?.length) {
      const resolution = await resolveReadingBookmark(owner, branch, transport);
      return (
        await disk(() => observeReadingBookmark(owner, branch, resolution))
      ).bookmark;
    }
    const receipt = await disk(() =>
      readReadingProgressOutbox(
        owner.storage,
        owner.binding,
        owner.identity.sourceType,
        owner.identity.sourceId,
      ),
    );
    if (receipt?.localCoreRevision) {
      if (
        receipt.localCoreRevision !== owner.identity.coreRevision ||
        receipt.request.document_revision !== owner.identity.documentRevision
      )
        throw new CacheReadError("revision-changed");
      if (!receipt.replayRejected) {
        try {
          const replayed = await replayReadingProgressReceipt({
            ...owner,
            ...transport,
            receipt,
            acknowledge: (sent, response) =>
              disk(async () => {
                await acknowledgeReadingBookmark(owner, sent, response);
              }),
          });
          if (replayed) continue;
          return await disk(() => readReadingBookmark(owner));
        } catch (error) {
          if ((error as { status?: number })?.status !== 409) throw error;
          // Known rejection stays sticky in the outbox. Reading the server below
          // can record an entry decision, but cannot authorize a new automatic PUT.
        }
      }
    } else {
      // Includes persisted aliases, not merely the canonical slot. Existing
      // confirmations and group fences retain their ownership for legacy work.
      const prepare = createReadingProgressPreparer({ ...owner, ...transport });
      await prepare(
        {
          source_type: owner.identity.sourceType,
          source_id: owner.identity.sourceId,
        },
        owner.signal,
      );
    }
    const captured = await disk(() => readReadingBookmark(owner));
    const resolution = await resolveReadingBookmark(owner, captured, transport);
    const observed = await disk(() =>
      observeReadingBookmark(owner, captured, resolution),
    );
    if (observed.obsolete) continue;
    if (
      observed.conflict ||
      !observed.bookmark?.value.pending ||
      receipt?.replayRejected
    )
      return observed.bookmark;
    // A rejection written during this pass must not be reinterpreted as a fresh
    // intent. stage returns it unchanged; replay on the next pass fails closed.
    await disk(() =>
      stageReadingBookmark(owner, observed.bookmark!, resolution),
    );
  }
  return await disk(() => readReadingBookmark(owner));
}
