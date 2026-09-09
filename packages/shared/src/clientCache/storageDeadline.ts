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

export function createStorageDeadline(
  milliseconds = CACHE_STORAGE_DEADLINE_MS,
) {
  let pending = 0;
  const queued = new Set<() => void>();
  const drain = () => {
    while (pending < MAX_PENDING && queued.size)
      queued.values().next().value!();
  };
  return <T>(
    operation: () => Promise<T>,
    onLate?: (result: T) => void,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (signal?.aborted || queued.size >= MAX_QUEUED)
      return Promise.reject(new CacheStorageNotStartedError());
    return new Promise<T>((resolve, reject) => {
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
        reject(new CacheStorageNotStartedError());
      };
      const start = () => {
        queued.delete(start);
        if (settled) return;
        if (signal?.aborted) {
          abort();
          return;
        }
        started = true;
        signal?.removeEventListener("abort", abort);
        pending++;
        let result: Promise<T>;
        try {
          result = operation();
        } catch (error) {
          result = Promise.reject(error);
        }
        Promise.resolve(result)
          .then(
            (value) => {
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
              if (!settled) {
                finish();
                reject(error);
              }
            },
          )
          .finally(() => {
            // A timed-out native operation still occupies its slot until it
            // actually settles. Never launch replacement work over a hung driver.
            pending--;
            drain();
          });
      };
      // Queuing and execution share one deadline. Expired/cancelled queued work
      // is removed, not detached to run (or write) after its caller falls back.
      const timer = setTimeout(() => {
        finish();
        reject(
          started
            ? new Error("Cache storage unavailable")
            : new CacheStorageNotStartedError(),
        );
      }, milliseconds);
      signal?.addEventListener("abort", abort, { once: true });
      queued.add(start);
      drain();
    });
  };
}
