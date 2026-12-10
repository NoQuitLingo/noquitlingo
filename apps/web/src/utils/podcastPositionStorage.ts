export interface PodcastLocalPosition {
  episodeId: number;
  position: number;
  current_position?: number;
  isFinished: boolean;
  timestamp: number;
  deviceId: string;
  deviceType: "mobile" | "tablet" | "desktop";
  playbackRate: number;
  pendingSync?: boolean;
  durationSeconds?: number;
}

const STORE = "scoped_positions";

function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted)
    throw new DOMException("Position operation aborted", "AbortError");
}
function observeAbort(transaction: IDBTransaction, signal?: AbortSignal) {
  const abort = () => {
    try {
      transaction.abort();
    } catch {
      /* Already complete. */
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  return () => signal?.removeEventListener("abort", abort);
}

/** Business progress is not cleared with read caches. v1's unattributed rows
 * remain in their original store, never silently adopted by a signed-in user. */
export function createPodcastPositionStorage(
  databaseName = "podcast_progress_db",
) {
  let opening: Promise<IDBDatabase> | undefined;
  const open = () => {
    if (opening) return opening;
    const attempt = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) {
          request.result.createObjectStore(STORE, {
            keyPath: ["scope", "episodeId"],
          });
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          if (opening === attempt) opening = undefined;
        };
        resolve(db);
      };
    });
    opening = attempt;
    void attempt.catch(() => {
      if (opening === attempt) opening = undefined;
    });
    return attempt;
  };
  return {
    async get(
      scope: string,
      episodeId: number,
      signal?: AbortSignal,
    ): Promise<PodcastLocalPosition | null> {
      if (!scope) return null;
      checkSignal(signal);
      const db = await open();
      checkSignal(signal);
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, "readonly");
        const cleanup = observeAbort(transaction, signal);
        const request = transaction.objectStore(STORE).get([scope, episodeId]);
        transaction.oncomplete = () => {
          cleanup();
          resolve(request.result ?? null);
        };
        transaction.onabort = () => {
          cleanup();
          reject(transaction.error ?? new Error("Position read aborted"));
        };
        transaction.onerror = () => {
          cleanup();
          reject(transaction.error);
        };
      });
    },
    async save(
      scope: string,
      position: PodcastLocalPosition,
      signal?: AbortSignal,
    ): Promise<PodcastLocalPosition> {
      if (!scope) throw new Error("Position scope is unavailable");
      checkSignal(signal);
      const db = await open();
      checkSignal(signal);
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite");
        const cleanup = observeAbort(transaction, signal);
        const store = transaction.objectStore(STORE);
        const existing = store.get([scope, position.episodeId]);
        let saved: PodcastLocalPosition;
        existing.onsuccess = () => {
          saved = {
            ...position,
            isFinished: Boolean(
              position.isFinished || existing.result?.isFinished,
            ),
          };
          store.put({ ...saved, scope });
        };
        transaction.oncomplete = () => {
          cleanup();
          resolve(saved);
        };
        transaction.onabort = () => {
          cleanup();
          reject(transaction.error ?? new Error("Position save aborted"));
        };
        transaction.onerror = () => {
          cleanup();
          reject(transaction.error);
        };
      });
    },
    async settlePending(
      scope: string,
      observation: PodcastLocalPosition,
      accepted?: Pick<
        PodcastLocalPosition,
        "position" | "isFinished" | "timestamp"
      >,
    ): Promise<void> {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        const request = store.get([scope, observation.episodeId]);
        request.onsuccess = () => {
          const latest = request.result as PodcastLocalPosition | undefined;
          if (
            !latest?.pendingSync ||
            latest.timestamp !== observation.timestamp ||
            latest.position !== observation.position
          ) {
            return;
          }
          store.put({
            ...latest,
            ...accepted,
            isFinished: Boolean(latest.isFinished || accepted?.isFinished),
            pendingSync: false,
          });
        };
        transaction.oncomplete = () => resolve();
        transaction.onabort = () =>
          reject(
            transaction.error ?? new Error("Position acknowledgement aborted"),
          );
      });
    },
    async close() {
      const attempt = opening;
      opening = undefined;
      (await attempt)?.close();
    },
  };
}
