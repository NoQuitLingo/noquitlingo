import { useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { type PodcastPlaybackError, usePodcastStore } from "@lumoralingo/store";

import { audioService } from "../../services/AudioService";
import { getPodcastPlaybackErrorMessage } from "./playerControls";
import { PodcastPlaybackErrorDialog } from "./PodcastPlaybackErrorDialog";

export function PodcastPlaybackErrorAlert() {
  const playbackError = usePodcastStore((state) => state.playbackError);
  const [appState, setAppState] = useState<AppStateStatus>(
    AppState.currentState,
  );
  const [presentedError, setPresentedError] =
    useState<PodcastPlaybackError | null>(null);
  const lastPresentedErrorRef = useRef<PodcastPlaybackError | null>(null);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      setAppState(nextState);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!playbackError) {
      lastPresentedErrorRef.current = null;
      setPresentedError(null);
      return;
    }
    if (
      appState !== "active" ||
      lastPresentedErrorRef.current === playbackError
    ) {
      return;
    }

    lastPresentedErrorRef.current = playbackError;
    setPresentedError(playbackError);
  }, [appState, playbackError]);

  if (!presentedError) return null;

  const dismiss = () => setPresentedError(null);
  const retry = () => {
    setPresentedError(null);
    void audioService.resume();
  };

  return (
    <PodcastPlaybackErrorDialog
      visible
      title={
        presentedError.recoverable
          ? "Playback interrupted"
          : "Unable to play this audio"
      }
      message={getPodcastPlaybackErrorMessage(presentedError.category)}
      canRetry={presentedError.recoverable}
      onDismiss={dismiss}
      onRetry={retry}
    />
  );
}
