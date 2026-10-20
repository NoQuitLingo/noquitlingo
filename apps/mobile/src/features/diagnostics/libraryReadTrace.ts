import type { CachePersistenceObservation } from "@lumoralingo/shared/client-cache";

export type LibraryViewObservation = {
  scope: string | null;
  focused: boolean;
  loading: boolean;
  refreshing: boolean;
  hasDirectory: boolean;
  hasPage: boolean;
  cacheBanner: boolean;
  actionBanner: boolean;
  failure: unknown;
};

type LibraryObservation =
  | { kind: "view"; value: LibraryViewObservation }
  | { kind: "storage"; value: CachePersistenceObservation };
const listeners = new Set<(event: LibraryObservation) => void>();

// Dependency-free producer seam: native initialization must not import the
// diagnostic uploader, auth, or another storage owner. No listener means no work.
function publish(event: LibraryObservation) {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Observation must not affect a read, native scheduling, or rendering.
    }
  }
}

export function observeLibraryStorage(value: CachePersistenceObservation) {
  if (listeners.size) publish({ kind: "storage", value });
}

export function observeLibraryView(value: LibraryViewObservation) {
  if (listeners.size) publish({ kind: "view", value });
}

export function subscribeLibraryReadTrace(
  listener: (event: LibraryObservation) => void,
) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
