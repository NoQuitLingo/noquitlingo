import {
  runWithRequestDeadline,
  type ContentAnchor,
  type ContentProgressRequest,
} from "@noquitlingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import type { ReadingCore } from "../clientCache/resources/readingCore";
import { getEpubClientReaderMode } from "./contentReaderMode";
import { requestReadingBookmarkSync } from "./readingBookmarkLifecycle";
import { notifyContentProgressChanged } from "./contentProgressEvents";
import {
  readReadingBookmark,
  saveReadingBookmark,
  type ReadingBookmarkIdentity,
  type ReadingBookmarkOwner,
  type ReadingBookmarkSnapshot,
} from "./readingBookmarkStore";
import {
  readingBookmarkDisk,
  ReadingBookmarkLocalFailure,
  readingBookmarkTransport,
  syncReadingBookmark,
  type ReadingBookmarkTransport,
} from "./readingBookmarkSync";

export function readingBookmarkIdentity(
  core: ReadingCore,
): ReadingBookmarkIdentity {
  const page = getEpubClientReaderMode(core) === "page";
  const revision =
    core.source_type === "epub"
      ? core.metadata.artifact_key
      : core.metadata.document_revision;
  return {
    sourceType: core.source_type,
    sourceId: core.id,
    coreRevision: core.core_revision,
    documentRevision:
      typeof revision === "string" && revision ? revision : null,
    kind: page ? "page" : "sentence",
    total: page
      ? core.blocks.filter(
          (block) => block.type === "image" && block.image_path,
        ).length
      : core.sentence_count,
  };
}
/** Learning decorations can arrive late; their cursor must not replace the
 * bookmark selected for this entry (including an intentionally unknown cursor). */
export function withReadingBookmarkAnchor<T extends ReadingCore>(
  article: T,
  anchor: ContentAnchor | null,
): T {
  const metadata = { ...article.metadata };
  delete metadata.resume_anchor;
  delete metadata.resume_progress_current;
  delete metadata.resume_progress_total;
  if (anchor) {
    metadata.resume_anchor = { ...anchor };
    metadata.resume_progress_current = anchor.index + 1;
    metadata.resume_progress_total =
      anchor.kind === "sentence"
        ? article.sentence_count
        : article.blocks.filter(
            (block) => block.type === "image" && block.image_path,
          ).length;
  }
  return { ...article, metadata };
}

export interface ReadingBookmarkState {
  ready: boolean;
  /** Frozen at entry. Background responses and saves never change restoration. */
  initialAnchor: ContentAnchor | null;
  localFailure: boolean;
  restriction: CacheReadError | null;
}
export interface ReadingBookmarkWriter {
  readonly documentRevision: string | null;
  save(request: ContentProgressRequest): Promise<void>;
  sync(): Promise<void>;
}
export function createReadingBookmarkController(
  options: ReadingBookmarkOwner & { transport?: ReadingBookmarkTransport },
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal.addEventListener("abort", abort, { once: true });
  if (options.signal.aborted) abort();
  const owner: ReadingBookmarkOwner = { ...options, signal: controller.signal };
  const transport = options.transport ?? readingBookmarkTransport;
  const current = () => !owner.signal.aborted && owner.binding.isCurrent();
  let state: ReadingBookmarkState = {
    ready: false,
    initialAnchor: null,
    localFailure: false,
    restriction: null,
  };
  const listeners = new Set<() => void>();
  let opened: Promise<void> | undefined, running: Promise<void> | undefined;
  let rerun = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsaved: ContentAnchor | null = null;
  let localHead: ReadingBookmarkSnapshot | null = null;
  let localWrites: Promise<void> = Promise.resolve();
  const publish = (patch: Partial<ReadingBookmarkState>) => {
    if (!current()) return;
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const failure = (error: unknown) => {
    if (!current()) return;
    if (error instanceof ReadingBookmarkLocalFailure)
      publish({ localFailure: true });
    else {
      const status = (error as { status?: number })?.status;
      const mapped =
        error instanceof CacheReadError
          ? error
          : typeof status === "number"
            ? cacheReadErrorForStatus(status)
            : null;
      if (
        mapped &&
        ["unauthorized", "forbidden", "not-found", "revision-changed"].includes(
          mapped.code,
        )
      )
        publish({ restriction: mapped });
      // Normal offline/pending/provider failures have no product notification.
    }
  };
  const sync = (): Promise<void> => {
    if (!current() || state.restriction || unsaved) return Promise.resolve();
    if (running) {
      rerun = true;
      return running;
    }
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    running = (async () => {
      try {
        do {
          rerun = false;
          const previousWriteId = localHead?.value.writeId;
          const synced = await syncReadingBookmark(owner, transport);
          // A server reconciliation is our new baseline, not an independent
          // device writer. Never replace the head of intervening navigation.
          if (
            localHead?.value.writeId === previousWriteId &&
            synced &&
            !synced.value.pending
          )
            localHead = synced;
        } while (rerun && current() && !unsaved);
      } catch (error) {
        failure(error);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
  const persist = async (anchor: ContentAnchor): Promise<boolean> => {
    if (!current()) return false;
    unsaved = anchor;
    try {
      // Accepted navigation may finish under its frozen identity after retirement.
      // Only short local writes enter this chain; HTTP always uses the live guard.
      const saved = localWrites
        .catch(() => undefined)
        .then(() =>
          runWithRequestDeadline((signal) => {
            const local = {
              ...owner,
              signal,
              binding: { ...owner.binding, isCurrent: () => !signal.aborted },
            };
            return readingBookmarkDisk(local, () =>
              saveReadingBookmark(local, anchor, localHead),
            );
          }, 2_000),
        );
      localWrites = saved.then(
        (value) => {
          localHead = value;
        },
        () => undefined,
      );
      await localWrites;
      await saved;
      if (!current()) return false;
      requestReadingBookmarkSync(owner.binding.scope);
      notifyContentProgressChanged({
        sourceType: owner.identity.sourceType,
        sourceId: owner.identity.sourceId,
        status: "progress",
      });
      if (unsaved === anchor) {
        unsaved = null;
        publish({ localFailure: false });
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void sync();
      }, 750);
      return true;
    } catch (error) {
      if (current() && unsaved === anchor) {
        publish({ localFailure: true });
        failure(error);
      }
      return false;
    }
  };
  return {
    documentRevision: owner.identity.documentRevision,
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(): Promise<void> {
      if (opened) return opened;
      opened = (async () => {
        try {
          let bookmark = await runWithRequestDeadline(
            (signal) =>
              readingBookmarkDisk({ ...owner, signal }, () =>
                readReadingBookmark({ ...owner, signal }),
              ),
            2_000,
            owner.signal,
          );
          if (!current()) return;
          localHead = bookmark;
          {
            // Give online reconciliation a bounded opportunity on every entry.
            // Offline/slow requests retain the device bookmark; their eventual
            // result updates disk only, never this entry's initial anchor.
            let deadline: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                sync(),
                new Promise<void>((resolve) => {
                  deadline = setTimeout(resolve, 2_000);
                }),
              ]);
            } finally {
              if (deadline) clearTimeout(deadline);
            }
            if (!current()) return;
            const headBeforeRead = localHead?.value.writeId;
            bookmark = await runWithRequestDeadline(
              (signal) =>
                readingBookmarkDisk({ ...owner, signal }, () =>
                  readReadingBookmark({ ...owner, signal }),
                ),
              2_000,
              owner.signal,
            );
            if (localHead?.value.writeId === headBeforeRead)
              localHead = bookmark;
            else bookmark = localHead;
          }
          publish({
            ready: true,
            initialAnchor: bookmark?.value.anchor ?? null,
          });
        } catch (error) {
          failure(error);
          publish({ ready: true, localFailure: true });
        }
      })();
      return opened;
    },
    // Commit the exact unit's final anchor locally. The lifecycle sync owner
    // outlives the route, so continuation never waits for the network.
    async saveChapterEnd() {
      if (!state.ready || state.restriction) return false;
      const { kind, total } = owner.identity;
      return persist({ kind, index: total - 1 });
    },
    async save(request: ContentProgressRequest) {
      if (!current() || !state.ready || state.restriction) return;
      if (
        request.source_type !== owner.identity.sourceType ||
        request.source_id !== owner.identity.sourceId ||
        request.anchor.kind !== owner.identity.kind
      )
        return;
      await persist(request.anchor);
    },
    sync,
    async retryLocal() {
      if (!current()) return;
      if (unsaved) await persist(unsaved);
      else {
        try {
          await readingBookmarkDisk(owner, () => readReadingBookmark(owner));
          publish({ localFailure: false });
          await sync();
        } catch (error) {
          failure(error);
        }
      }
    },
    dispose() {
      abort();
      options.signal.removeEventListener("abort", abort);
      if (timer) clearTimeout(timer);
      listeners.clear();
    },
  };
}
export type ReadingBookmarkController = ReturnType<
  typeof createReadingBookmarkController
>;
