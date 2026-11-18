import type { CacheInvalidation, ClientCacheStorage } from "./types";

/** Initialize only the storage owner, without suspending the application's root. */
export function deferClientCacheStorage(
  open: () => Promise<ClientCacheStorage>,
): ClientCacheStorage {
  let opened: Promise<ClientCacheStorage> | undefined;
  let retryAfter = 0;
  let unsubscribeStorage: (() => void) | undefined;
  const listeners = new Set<(change: CacheInvalidation) => void>();
  const attach = (storage: ClientCacheStorage) => {
    if (unsubscribeStorage || !listeners.size) return;
    unsubscribeStorage = storage.subscribe?.((change) => {
      for (const listener of listeners) listener(change);
    });
  };
  const get = (): Promise<ClientCacheStorage> => {
    if (opened) return opened;
    if (Date.now() < retryAfter)
      return Promise.reject(new Error("Cache storage unavailable"));
    opened = Promise.resolve()
      .then(open)
      .then((storage) => {
        attach(storage);
        return storage;
      })
      .catch((error: unknown) => {
        opened = undefined;
        // Recover transient open failures on a later read/foreground, without
        // retrying once per mounted resource and overwhelming native storage.
        retryAfter = Date.now() + 30_000;
        throw error;
      });
    return opened;
  };
  return {
    read: async (...args) => (await get()).read(...args),
    commit: async (...args) => (await get()).commit(...args),
    invalidate: async (...args) => (await get()).invalidate(...args),
    usage: async (...args) => (await get()).usage(...args),
    subscribe: (listener) => {
      listeners.add(listener);
      void get()
        .then(attach)
        .catch(() => undefined);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          unsubscribeStorage?.();
          unsubscribeStorage = undefined;
        }
      };
    },
  };
}
