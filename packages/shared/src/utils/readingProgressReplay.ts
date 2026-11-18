import {
  runWithRequestDeadline,
  type ContentProgressResponse,
  type ReadingProgressReplayRequest,
  type ReadingProgressResolution,
  type ReadingProgressResolutionRequest,
} from "@lumoralingo/api";
import type { ReadingProgressBinding } from "./readingProgressBinding";
import {
  acknowledgeReadingProgressOutbox,
  prepareReadingProgressReplay,
  readReadingProgressOutbox,
  rejectReadingProgressReplay,
  type ReadingProgressSnapshot,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";

/** One business receipt, not a background all-domain sync engine. The caller
 * must select/group receipts before enabling an interactive progress writer. */
export interface ReadingProgressReplayOptions {
  storage: ReadingProgressStorage;
  binding: ReadingProgressBinding;
  receipt: ReadingProgressSnapshot;
  signal: AbortSignal;
  resolve: (
    request: ReadingProgressResolutionRequest,
    signal: AbortSignal,
  ) => Promise<ReadingProgressResolution>;
  send: (
    request: ReadingProgressReplayRequest,
    signal: AbortSignal,
  ) => Promise<ContentProgressResponse>;
  /** Group owners recheck all captured aliases before sending, and persist a
   * durable confirmation before deleting any member. Neither hook holds HTTP
   * under a storage lock. The default remains exact single-receipt ACK. */
  beforeSend?: (
    receipt: ReadingProgressSnapshot,
    signal: AbortSignal,
  ) => Promise<void>;
  acknowledge?: (
    receipt: ReadingProgressSnapshot,
    response: ContentProgressResponse,
    signal: AbortSignal,
  ) => Promise<void>;
}

export function replayReadingProgressReceipt(
  options: ReadingProgressReplayOptions,
): Promise<ContentProgressResponse | null> {
  return runWithRequestDeadline(
    (signal) => replayReceipt({ ...options, signal }),
    35_000,
    options.signal,
  );
}

async function replayReceipt({
  storage,
  binding,
  receipt,
  signal,
  resolve,
  send,
  beforeSend,
  acknowledge,
}: ReadingProgressReplayOptions): Promise<ContentProgressResponse | null> {
  const check = () => {
    if (storage.canCompareReadingProgress?.() === false)
      throw new Error("Atomic reading progress storage unavailable");
    if (signal.aborted || !binding.isCurrent())
      throw new Error("Reading progress replay retired");
  };
  check();
  let current = await readReadingProgressOutbox(
    storage,
    binding,
    receipt.request.source_type,
    receipt.request.source_id,
  );
  check();
  if (!current || current.raw !== receipt.raw || current.key !== receipt.key)
    return null;
  if (current.replayRejected)
    throw new Error("Reading progress requires a new explicit decision");
  const sourceType = current.request.source_type;
  if (
    (sourceType !== "epub" && sourceType !== "plain_text") ||
    (current.request.anchor.kind !== "sentence" && !current.localCoreRevision)
  )
    throw new Error("Unsupported reading replay receipt");
  if (!current.replayBasis) {
    const resolution = await runWithRequestDeadline(
      (requestSignal) =>
        resolve(
          {
            source_type: sourceType,
            source_id: current!.request.source_id,
            anchor: { ...current!.request.anchor },
          },
          requestSignal,
        ),
      15_000,
      signal,
    );
    check();
    current = await prepareReadingProgressReplay(
      storage,
      binding,
      current,
      resolution,
      signal,
    );
    if (!current) return null;
  }
  check();
  const basis = current.replayBasis!;
  const latest = await readReadingProgressOutbox(
    storage,
    binding,
    sourceType,
    current.request.source_id,
  );
  check();
  if (!latest || latest.raw !== current.raw) return null;
  await beforeSend?.(current, signal);
  check();
  const response = await runWithRequestDeadline(
    (requestSignal) =>
      send(
        {
          source_type: sourceType,
          source_id: current!.request.source_id,
          anchor: { ...current!.request.anchor },
          content_version: basis.content_version,
          progress_version: basis.progress_version,
          ...(current!.localCoreRevision
            ? {
                document_revision: current!.request.document_revision,
                is_completed: current!.isCompleted ?? false,
              }
            : {}),
        },
        requestSignal,
      ),
    15_000,
    signal,
  ).catch(async (error: unknown) => {
    if ((error as { status?: unknown } | null)?.status === 409) {
      check();
      await rejectReadingProgressReplay(storage, binding, current!, signal);
    }
    throw error;
  });
  check();
  if (
    !response ||
    response.source_type !== sourceType ||
    response.source_id !== basis.source_id ||
    response.anchor?.kind !== basis.anchor.kind ||
    response.anchor.index !== basis.anchor.index
  )
    throw new Error("Reading replay acknowledgement mismatch");
  if (acknowledge) await acknowledge(current, response, signal);
  else await acknowledgeReadingProgressOutbox(storage, current);
  check();
  return response;
}
