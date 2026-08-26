import { useSyncExternalStore } from "react";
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

export function resetMobilePodcastActivityMetadata(): void {
  snapshot = {};
  for (const listener of listeners) listener();
}

export function clearMobilePodcastActivityMetadataForTest(): void {
  snapshot = {};
  listeners.clear();
}
