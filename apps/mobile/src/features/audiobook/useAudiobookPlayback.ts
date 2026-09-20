import { useSyncExternalStore } from "react";

import { audiobookPlaybackService } from "../../services/AudiobookPlaybackService";

export function useAudiobookPlayback() {
  return useSyncExternalStore(
    audiobookPlaybackService.subscribe,
    audiobookPlaybackService.getSnapshot,
    audiobookPlaybackService.getSnapshot,
  );
}
