import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PodcastAlignmentWindow } from "@noquitlingo/shared";
import { RecentPodcastAudio } from "./recentPodcastAudio";
import { disposePodcastPlaybackAudioGraph } from "../../context/podcast/podcastPlaybackAudioGraph";

/** Capture only the actual intensive player's source, never a second download. */
export function useRecentPodcastAudio(
  audioRef: RefObject<HTMLAudioElement | null>,
  enabled: boolean,
) {
  const captureRef = useRef<RecentPodcastAudio | null>(null);
  const capturedElement = useRef<HTMLAudioElement | null>(null);
  const [captureReady, setCaptureReady] = useState(false);
  const lifecycle = useRef({ generation: 0 });
  const enabledRef = useRef(enabled);
  useLayoutEffect(() => {
    enabledRef.current = enabled;
    captureRef.current?.setEnabled(enabled);
  }, [enabled]);

  useEffect(() => {
    if (
      capturedElement.current &&
      capturedElement.current !== audioRef.current
    ) {
      captureRef.current?.dispose();
      disposePodcastPlaybackAudioGraph(capturedElement.current);
      captureRef.current = null;
      capturedElement.current = null;
      setCaptureReady(false);
    }
    if (
      !enabled ||
      !audioRef.current ||
      captureRef.current ||
      typeof AudioContext === "undefined" ||
      typeof AudioWorkletNode === "undefined"
    )
      return;
    try {
      const capture = new RecentPodcastAudio(audioRef.current);
      captureRef.current = capture;
      capturedElement.current = audioRef.current;
      void capture.ready.then(
        () => {
          if (captureRef.current === capture) setCaptureReady(true);
        },
        () => undefined,
      );
    } catch {
      // Unsupported capture is not an audio playback failure.
    }
  }, [audioRef, enabled]);

  useEffect(() => {
    const state = lifecycle.current;
    const generation = ++state.generation;
    return () => {
      // StrictMode replays effects on the same HTMLAudioElement. It must not
      // create a second MediaElementSource (which the platform forbids).
      queueMicrotask(() => {
        if (generation !== state.generation) return;
        captureRef.current?.dispose();
        if (capturedElement.current)
          disposePodcastPlaybackAudioGraph(capturedElement.current);
        captureRef.current = null;
        capturedElement.current = null;
      });
    };
  }, []);

  const snapshot = useCallback(
    async (seconds: 15 | 30): Promise<PodcastAlignmentWindow | null> => {
      const capture = captureRef.current;
      if (!enabledRef.current || !capture)
        throw new Error("capture_unavailable");
      const window = await capture.snapshot(seconds);
      if (!window) return null;
      return {
        ...window,
        isSameSource: () =>
          enabledRef.current &&
          captureRef.current === capture &&
          capture.isSameSource(window),
        isCurrent: () =>
          enabledRef.current &&
          captureRef.current === capture &&
          capture.isCurrent(window),
      };
    },
    [],
  );
  return { snapshot, available: enabled && captureReady };
}
