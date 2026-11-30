import { useSyncExternalStore } from "react";
import { mobileAudioOwnership } from "../../services/MobileAudioOwnership";

const subscribe = (listener: () => void) =>
  mobileAudioOwnership.subscribe(listener);

export function getNormalPlaybackKind() {
  const owner = mobileAudioOwnership.getSnapshot()?.kind;
  if (owner === "audiobook-normal") return "audiobook";
  // Podcast publishes initial metadata before claiming the native player.
  if (!owner || owner === "podcast-normal") return "podcast";
  return null;
}

export function useNormalPlaybackKind() {
  return useSyncExternalStore(
    subscribe,
    getNormalPlaybackKind,
    getNormalPlaybackKind,
  );
}

export const podcastPlayerKey = (episodeId: number) => `podcast:${episodeId}`;
export const audiobookPlayerKey = (bookId: string) => `audiobook:${bookId}`;

export function getPlaybackStatus({
  hasPlaybackError = false,
  isEpisodeLoading = false,
  isBuffering,
  hasPlaybackTiming,
  isPlaying,
}: {
  hasPlaybackError?: boolean;
  isEpisodeLoading?: boolean;
  isBuffering: boolean;
  hasPlaybackTiming: boolean;
  isPlaying: boolean;
}): "loading" | "playing" | "paused" | "error" {
  if (hasPlaybackError) return "error";
  if (isEpisodeLoading || isBuffering || (!hasPlaybackTiming && !isPlaying)) {
    return "loading";
  }
  return isPlaying ? "playing" : "paused";
}
