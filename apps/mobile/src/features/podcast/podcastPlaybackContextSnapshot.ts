import { useSyncExternalStore } from "react";
import type { PodcastPlaybackContext } from "@lumoralingo/api";

function createSnapshot(context: PodcastPlaybackContext) {
  if (context.mode === "single") return Object.freeze({ ...context });
  return Object.freeze({
    ...context,
    queue: context.queue ? Object.freeze([...context.queue]) : undefined,
  });
}

let snapshot = createSnapshot({ mode: "single" });
const listeners = new Set<() => void>();

export function publishPodcastPlaybackContextSnapshot(
  context: PodcastPlaybackContext,
): void {
  snapshot = createSnapshot(context);
  for (const listener of listeners) listener();
}

// Stable immutable reads are required by useSyncExternalStore. Copying the queue
// here also made every playback tick repeat the bridge's whole-queue projection.
export function getPodcastPlaybackContextSnapshot() {
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePodcastPlaybackContextSnapshot() {
  return useSyncExternalStore(
    subscribe,
    getPodcastPlaybackContextSnapshot,
    getPodcastPlaybackContextSnapshot,
  );
}

export function resetPodcastPlaybackContextSnapshot(): void {
  publishPodcastPlaybackContextSnapshot({ mode: "single" });
}
