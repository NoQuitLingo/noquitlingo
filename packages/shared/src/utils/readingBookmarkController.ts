import {
  runWithRequestDeadline,
  type ContentAnchor,
  type ContentProgressRequest,
} from "@lumoralingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import type { ReadingCore } from "../clientCache/resources/readingCore";
import { getEpubClientReaderMode } from "./contentReaderMode";
import { requestReadingBookmarkSync } from "./readingBookmarkLifecycle";
import { readReadingProgressOutbox } from "./readingProgressOutbox";
import {
  ReadingProgressConflict,
  type ReadingProgressDecisionHandle,
} from "./readingProgressPreparation";
import {
  chooseReadingBookmark,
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
  resolveReadingBookmark,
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

class BookmarkDecision implements ReadingProgressDecisionHandle {
  readonly candidates;
  readonly remoteIndex;
  constructor(
    private owner: ReadingBookmarkOwner,
    private captured: ReadingBookmarkSnapshot,
    private transport: ReadingBookmarkTransport,
  ) {
    this.candidates = [
      captured.value,
      ...(captured.value.alternatives ?? []),
    ].map((candidate) => ({ index: candidate.anchor.index, savedAt: null }));
    this.remoteIndex = captured.value.conflict?.progress.anchor?.index ?? null;
  }
  get scope() {
    return this.owner.binding.scope;
  }
  isCurrent() {
    return !this.owner.signal.aborted && this.owner.binding.isCurrent();
  }
  async choose(choice: "remote" | number, signal: AbortSignal) {
    if (
      !this.isCurrent() ||
      (choice !== "remote" &&
        (!Number.isSafeInteger(choice) ||
          choice < 0 ||
          choice >= this.candidates.length))
    )
      throw new CacheReadError("obsolete");
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.owner.signal.addEventListener("abort", abort, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    const owner = { ...this.owner, signal: controller.signal };
    try {
      await runWithRequestDeadline(
        async (activeSignal) => {
          const active = { ...owner, signal: activeSignal };
          const receipt = await readingBookmarkDisk(active, () =>
            readReadingProgressOutbox(
              active.storage,
              active.binding,
              active.identity.sourceType,
              active.identity.sourceId,
            ),
          );
          const resolution = await resolveReadingBookmark(
            active,
            this.captured,
            this.transport,
          );
          await readingBookmarkDisk(active, () =>
            chooseReadingBookmark(
              active,
              this.captured,
              receipt,
              resolution,
              choice === 0 ? "local" : choice,
            ),
          );
        },
        35_000,
        owner.signal,
      );
      if (this.isCurrent()) requestReadingBookmarkSync(owner.binding.scope);
    } finally {
      this.owner.signal.removeEventListener("abort", abort);
      signal.removeEventListener("abort", abort);
      abort();
    }
  }
}
export interface ReadingBookmarkState {
  ready: boolean;
  /** Frozen at entry. Background responses and saves never change restoration. */
  initialAnchor: ContentAnchor | null;
  entryConflict: ReadingProgressDecisionHandle | null;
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
    entryConflict: null,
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
  let legacyConflict: ReadingProgressConflict | null = null;
  const publish = (patch: Partial<ReadingBookmarkState>) => {
    if (!current()) return;
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const failure = (error: unknown) => {
    if (!current()) return;
    if (error instanceof ReadingBookmarkLocalFailure)
      publish({ localFailure: true });
    else if (error instanceof ReadingProgressConflict) legacyConflict = error;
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
          await syncReadingBookmark(owner, transport);
        } while (rerun && current() && !unsaved);
      } catch (error) {
        failure(error);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
  const persist = async (anchor: ContentAnchor) => {
    if (!current()) return;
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
      if (!current()) return;
      requestReadingBookmarkSync(owner.binding.scope);
      if (unsaved === anchor) {
        unsaved = null;
        publish({ localFailure: false });
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void sync();
      }, 750);
    } catch (error) {
      if (current() && unsaved === anchor) {
        publish({ localFailure: true });
        failure(error);
      }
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
          if (!bookmark) {
            // First entry on this device has no local position. Give the indexed
            // resolve path a small opportunity to restore it, without making an
            // offline/hung provider a prerequisite for reading cached text.
            let deadline: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                sync(),
                new Promise<void>((resolve) => {
                  deadline = setTimeout(resolve, 1_000);
                }),
              ]);
            } finally {
              if (deadline) clearTimeout(deadline);
            }
            if (!current()) return;
            bookmark = await runWithRequestDeadline(
              (signal) =>
                readingBookmarkDisk({ ...owner, signal }, () =>
                  readReadingBookmark({ ...owner, signal }),
                ),
              2_000,
              owner.signal,
            );
          }
          localHead = bookmark;
          publish({
            ready: true,
            initialAnchor: bookmark?.value.anchor ?? null,
            entryConflict:
              bookmark &&
              (bookmark.value.conflict || bookmark.value.alternatives?.length)
                ? new BookmarkDecision(owner, bookmark, transport)
                : legacyConflict,
          });
          if (!state.entryConflict) void sync();
        } catch (error) {
          failure(error);
          publish({ ready: true, localFailure: true });
        }
      })();
      return opened;
    },
    async save(request: ContentProgressRequest) {
      if (
        !current() ||
        !state.ready ||
        state.restriction ||
        state.entryConflict
      )
        return;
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
