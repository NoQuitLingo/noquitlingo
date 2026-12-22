import type { ClientCacheStorage } from "@noquitlingo/shared/client-cache";
import type { getDesktopClientCache } from "../utils/desktopBridge";

/** Only transportable options cross preload. Signals and publication guards
 * belong to the renderer; main owns paths, time, budgets and durable CAS. */
export function createDesktopClientCacheStorage(
  bridge: NonNullable<ReturnType<typeof getDesktopClientCache>>,
): ClientCacheStorage {
  return {
    read: (scope, key, _now, options) =>
      bridge.read(
        scope,
        key,
        options?.reservePageRevision
          ? { reservePageRevision: true }
          : undefined,
      ),
    commit: (entry, generation) => bridge.commit(entry, generation),
    invalidate: (...args) => bridge.invalidate(...args),
    usage: (scope, domains) => bridge.usage(scope, domains),
    subscribe: (listener) => bridge.subscribe(listener),
  };
}
