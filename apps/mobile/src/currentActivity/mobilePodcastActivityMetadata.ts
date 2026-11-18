import { useEffect, useSyncExternalStore } from "react";
import type {
  PodcastFeedActivityInput,
  PodcastLiveCaptionActivityInput,
  PodcastPlaybackSourceActivityInput,
  PodcastQueueItemActivityInput,
} from "@lumoralingo/shared/current-activity";

export interface MobilePodcastActivityMetadata {
  currentFeed?: PodcastFeedActivityInput;
  playbackSource?: PodcastPlaybackSourceActivityInput;
  queue?: PodcastQueueItemActivityInput[];
  queueIndex?: number;
  liveCaptions?: PodcastLiveCaptionActivityInput;
}

type Listener = () => void;

let snapshot: MobilePodcastActivityMetadata = {};
const listeners = new Set<Listener>();

export function setMobilePodcastActivityMetadata(
  next: MobilePodcastActivityMetadata,
): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function clearMobilePodcastLiveCaptionMetadata(): void {
  if (!snapshot.liveCaptions) return;
  snapshot = { ...snapshot, liveCaptions: undefined };
  for (const listener of listeners) listener();
}

export function getMobilePodcastActivityMetadata(): MobilePodcastActivityMetadata {
  return snapshot;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMobilePodcastActivityMetadata(): MobilePodcastActivityMetadata {
  return useSyncExternalStore(
    subscribe,
    getMobilePodcastActivityMetadata,
    getMobilePodcastActivityMetadata,
  );
}

// The normal player owns caption metadata only for its mounted lifetime.
// Unrelated player renders must not clear it between publication effects.
export function usePublishMobilePodcastActivityMetadata(
  metadata: MobilePodcastActivityMetadata,
): void {
  useEffect(() => {
    setMobilePodcastActivityMetadata(metadata);
  }, [metadata]);
  useEffect(() => clearMobilePodcastLiveCaptionMetadata, []);
}

export function resetMobilePodcastActivityMetadata(): void {
  snapshot = {};
  for (const listener of listeners) listener();
}

export function clearMobilePodcastActivityMetadataForTest(): void {
  snapshot = {};
  listeners.clear();
}
