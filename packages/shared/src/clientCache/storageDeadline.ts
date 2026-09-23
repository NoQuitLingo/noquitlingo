import type { CacheStoragePhase } from "./types";

/** Native/IndexedDB operations cannot always be cancelled. Keep the UI wait and
 * the number of still-running operations bounded, even if the driver wedges. */
export const CACHE_STORAGE_DEADLINE_MS = 2_000;
const MAX_PENDING = 8;
const MAX_QUEUED = 64;

/** Admission failed before the callback ran: no native write can arrive later. */
export class CacheStorageNotStartedError extends Error {
  constructor() {
    super("Cache storage unavailable");
    this.name = "CacheStorageNotStartedError";
  }
}

/** Wait is UI-bounded; completion retains actual native ownership. Queued work
 * rejected before admission rejects both. Started work keeps its bounded slot. */
export type CacheStorageOperation<T> = Promise<T> & { completion: Promise<T> };

export function createStorageDeadline(
  milliseconds = CACHE_STORAGE_DEADLINE_MS,
  options: { maxPending?: number; executionDeadline?: boolean } = {},
) {
  const maxPending = options.maxPending ?? MAX_PENDING;
  let pending = 0;
  const queued = new Set<() => void>();
  const drain = () => {
    while (pending < maxPending && queued.size) queued.values().next().value!();
  };
  return <T>(
    operation: () => Promise<T>,
    onLate?: (result: T) => void,
    signal?: AbortSignal,
    observe?: (phase: CacheStoragePhase) => void,
  ): CacheStorageOperation<T> => {
    const report = (phase: CacheStoragePhase) => {
      try {
        observe?.(phase);
      } catch {
        /* Diagnostics never own scheduling. */
      }
    };
    if (signal?.aborted || queued.size >= MAX_QUEUED) {
      report("not-started");
      const rejected = Promise.reject<T>(new CacheStorageNotStartedError());
      void rejected.catch(() => undefined);
      return Object.assign(rejected, { completion: rejected });
    }
    report("queued");
    let complete!: (value: T) => void;
    let fail!: (error: unknown) => void;
    const completion = new Promise<T>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    void completion.catch(() => undefined);
    const wait = new Promise<T>((resolve, reject) => {
      let started = false;
      let settled = false;
      const finish = () => {
        settled = true;
        clearTimeout(timer);
        queued.delete(start);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        if (started || settled) return;
        finish();
        report("not-started");
        const error = new CacheStorageNotStartedError();
        fail(error);
        reject(error);
      };
      const start = () => {
        queued.delete(start);
        if (settled) return;
        if (signal?.aborted) {
          abort();
          return;
        }
        started = true;
        // A native executor must retain the actual completion promise after
        // admission; its caller's deadline cannot authorize close/overlap.
        if (options.executionDeadline === false) clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        pending++;
        report("started");
        let result: Promise<T>;
        try {
          result = operation();
        } catch (error) {
          result = Promise.reject(error);
        }
        Promise.resolve(result).then(
          (value) => {
            // Release the native slot before publishing to callers. A caller's
            // synchronous render must not strand the next already-queued read.
            pending--;
            drain();
            complete(value);
            report(settled ? "late-completed" : "completed");
            if (settled) {
              try {
                onLate?.(value);
              } catch {
                /* Late cleanup is best effort. */
              }
            } else {
              finish();
              resolve(value);
            }
          },
          (error: unknown) => {
            pending--;
            drain();
            fail(error);
            report(
              error instanceof CacheStorageNotStartedError
                ? "not-started"
                : settled
                  ? "late-failed"
                  : "failed",
            );
            if (!settled) {
              finish();
              reject(error);
            }
          },
        );
      };
      // Queuing and execution share one deadline. Expired/cancelled queued work
      // is removed, not detached to run (or write) after its caller falls back.
      const timer = setTimeout(() => {
        finish();
        report(started ? "deadline" : "not-started");
        const error = started
          ? new Error("Cache storage unavailable")
          : new CacheStorageNotStartedError();
        if (!started) fail(error);
        reject(error);
      }, milliseconds);
      signal?.addEventListener("abort", abort, { once: true });
      queued.add(start);
      drain();
    });
    // Either wait or completion may be intentionally consumed on its own.
    void wait.catch(() => undefined);
    return Object.assign(wait, { completion });
  };
}
