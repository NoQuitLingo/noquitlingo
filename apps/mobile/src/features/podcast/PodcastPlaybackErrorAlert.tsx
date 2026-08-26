import { useEffect, useRef } from "react";
import { type PodcastPlaybackError, usePodcastStore } from "@lumoralingo/store";

import {
  confirmNativeDialog,
  showNativeAlert,
} from "../../components/ui/nativeDialog";
import { audioService } from "../../services/AudioService";
import { getPodcastPlaybackErrorMessage } from "./playerControls";

export function PodcastPlaybackErrorAlert() {
  const playbackError = usePodcastStore((state) => state.playbackError);
  const lastQueuedErrorRef = useRef<PodcastPlaybackError | null>(null);

  useEffect(() => {
    if (!playbackError) {
      lastQueuedErrorRef.current = null;
      return;
    }
    if (lastQueuedErrorRef.current === playbackError) return;

    lastQueuedErrorRef.current = playbackError;
    const controller = new AbortController();
    const title = playbackError.recoverable
      ? "Playback interrupted"
      : "Unable to play this audio";
    const message = getPodcastPlaybackErrorMessage(playbackError.category);

    if (playbackError.recoverable) {
      void confirmNativeDialog({
        title,
        message,
        confirmLabel: "Retry",
        cancelLabel: "Not now",
        signal: controller.signal,
      }).then((shouldRetry) => {
        if (shouldRetry) void audioService.resume();
      });
    } else {
      void showNativeAlert({ title, message, signal: controller.signal });
    }

    return () => controller.abort();
  }, [playbackError]);

  return null;
}
