import type { MediaStorage, MediaInvalidation } from "./types";

export function deferMediaStorage(
  open: () => Promise<MediaStorage>,
): MediaStorage {
  let pending: Promise<MediaStorage> | undefined;
  let retryAfter = 0;
  let opened: MediaStorage | undefined;
  let unsubscribe: (() => void) | undefined;
  const listeners = new Set<(change: MediaInvalidation) => void>();
  const attach = () => {
    if (!unsubscribe && listeners.size) {
      unsubscribe = opened?.subscribe?.((change) => {
        for (const listener of listeners) listener(change);
      });
    }
  };
  const get = () => {
    if (pending) return pending;
    if (Date.now() < retryAfter)
      return Promise.reject(new Error("Media cache unavailable"));
    pending = Promise.resolve()
      .then(open)
      .then((storage) => {
        opened = storage;
        attach();
        return storage;
      })
      .catch((error: unknown) => {
        pending = undefined;
        retryAfter = Date.now() + 30_000;
        throw error;
      });
    return pending;
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      attach();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          unsubscribe?.();
          unsubscribe = undefined;
        }
      };
    },
    read: async (...args) => (await get()).read(...args),
    commit: async (...args) => (await get()).commit(...args),
    commitAndOpen: async (...args) => {
      const storage = await get();
      return storage.commitAndOpen?.(...args) ?? storage.commit(...args);
    },
    revalidate: async (...args) => (await get()).revalidate(...args),
    invalidate: async (...args) => (await get()).invalidate(...args),
    usage: async (...args) => (await get()).usage(...args),
    repair: async (...args) => (await get()).repair(...args),
  };
}
