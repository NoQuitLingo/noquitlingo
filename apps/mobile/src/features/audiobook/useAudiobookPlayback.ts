import { useSyncExternalStore } from "react";

import {
  audiobookPlaybackService,
  type AudiobookPlaybackState,
} from "../../services/AudiobookPlaybackService";

export function useAudiobookPlayback() {
  return useSyncExternalStore(
    audiobookPlaybackService.subscribe,
    audiobookPlaybackService.getSnapshot,
    audiobookPlaybackService.getSnapshot,
  );
}

export function useAudiobookPlaybackValue<
  T extends string | number | boolean | null,
>(select: (state: AudiobookPlaybackState) => T) {
  const getValue = () => select(audiobookPlaybackService.getSnapshot());
  return useSyncExternalStore(
    audiobookPlaybackService.subscribe,
    getValue,
    getValue,
  );
}

const playerBarFields = [
  "activeBookId",
  "artworkUrl",
  "audioDurationMillis",
  "bookTitle",
  "currentTrackId",
  "currentTrackTitle",
  "errorCode",
  "isAudioBuffering",
  "isAudioPlaying",
  "isAudioReady",
] as const;

type PlayerBarPlayback = Pick<
  AudiobookPlaybackState,
  (typeof playerBarFields)[number]
>;
let barPlayback: PlayerBarPlayback | undefined;
function getPlayerBarPlayback(): PlayerBarPlayback {
  const next = audiobookPlaybackService.getSnapshot();
  const current = barPlayback;
  if (current && playerBarFields.every((key) => current[key] === next[key])) {
    return current;
  }
  barPlayback = next;
  return next;
}

export function useAudiobookPlayerBarPlayback() {
  return useSyncExternalStore(
    audiobookPlaybackService.subscribe,
    getPlayerBarPlayback,
    getPlayerBarPlayback,
  );
}
