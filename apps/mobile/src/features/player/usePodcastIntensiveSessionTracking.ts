import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { PodcastSessionTracker } from "../../services/PodcastSessionTracker";
import type { UnifiedSourceType } from "./unifiedPlayerTypes";
import { PODCAST_SESSION_HEARTBEAT_MS } from "./unifiedPlayerUtils";

const PODCAST_INTERACTION_SNAPSHOT_INTERVAL_MS = 5_000;

type UsePodcastIntensiveSessionTrackingOptions = {
  sourceType: UnifiedSourceType | null;
  contentId?: string | null;
  isAudioPlaying: boolean;
  currentAudioSeconds: number;
  totalAudioSeconds: number;
  audioPositionSecondsRef: RefObject<number>;
  isAudioPlayingRef: RefObject<boolean>;
};

export function usePodcastIntensiveSessionTracking({
  sourceType,
  contentId,
  isAudioPlaying,
  currentAudioSeconds,
  totalAudioSeconds,
  audioPositionSecondsRef,
  isAudioPlayingRef,
}: UsePodcastIntensiveSessionTrackingOptions) {
  const podcastSessionTrackerRef = useRef<PodcastSessionTracker | null>(null);
  const podcastSessionStartInFlightRef = useRef(false);
  const podcastSessionFinalizedRef = useRef(false);
  const podcastSessionPendingFinalizeRef = useRef(false);
  const podcastWasPlayingRef = useRef(false);
  const lastInteractionSnapshotMsRef = useRef(0);
  const [sessionKey, setSessionKey] = useState<string | null>(null);

  useEffect(() => {
    podcastSessionTrackerRef.current = null;
    podcastSessionStartInFlightRef.current = false;
    podcastSessionFinalizedRef.current = false;
    podcastSessionPendingFinalizeRef.current = false;
    podcastWasPlayingRef.current = false;
    lastInteractionSnapshotMsRef.current = 0;
    setSessionKey(null);
  }, [contentId, sourceType]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) return;
    const episodeId = Number(contentId);
    if (!Number.isFinite(episodeId) || episodeId <= 0) return;
    if (!isAudioPlaying) return;
    if (podcastSessionFinalizedRef.current) return;
    if (
      podcastSessionTrackerRef.current ||
      podcastSessionStartInFlightRef.current
    ) {
      return;
    }

    let cancelled = false;
    podcastSessionStartInFlightRef.current = true;
    const tracker = new PodcastSessionTracker({
      episodeId,
      listeningMode: "intensive",
      getSnapshot: () => ({
        positionSeconds: audioPositionSecondsRef.current || 0,
        playbackRate: 1,
        isPlaying: isAudioPlayingRef.current,
      }),
    });

    void tracker
      .start()
      .then((response) => {
        setSessionKey(`podcast-session:${response.session_id}`);
        if (podcastSessionPendingFinalizeRef.current) {
          podcastSessionPendingFinalizeRef.current = false;
          podcastSessionFinalizedRef.current = true;
          return tracker.end(true);
        }
        if (cancelled) {
          void tracker.end(false).catch(() => undefined);
          return null;
        }
        podcastSessionTrackerRef.current = tracker;
        return tracker.ingest("manual");
      })
      .catch((sessionError) => {
        if (cancelled) return;
        console.warn(
          "[UnifiedPlayer] Failed to start podcast session:",
          sessionError,
        );
      })
      .finally(() => {
        podcastSessionStartInFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [
    audioPositionSecondsRef,
    contentId,
    isAudioPlaying,
    isAudioPlayingRef,
    sourceType,
  ]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) {
      podcastWasPlayingRef.current = isAudioPlaying;
      return;
    }

    const justPaused = podcastWasPlayingRef.current && !isAudioPlaying;
    podcastWasPlayingRef.current = isAudioPlaying;
    if (!justPaused || podcastSessionFinalizedRef.current) return;

    const tracker = podcastSessionTrackerRef.current;
    if (!tracker) return;
    void tracker.ingest("pause").catch((sessionError) => {
      console.warn(
        "[UnifiedPlayer] Failed to pause podcast session:",
        sessionError,
      );
    });
  }, [contentId, isAudioPlaying, sourceType]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) return;

    const timer = setInterval(() => {
      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;
      const shouldHeartbeat =
        isAudioPlayingRef.current || tracker.isInteractionActive();
      if (!shouldHeartbeat || podcastSessionFinalizedRef.current) return;
      void tracker.ingest("heartbeat").catch((sessionError) => {
        console.warn(
          "[UnifiedPlayer] Failed to heartbeat podcast session:",
          sessionError,
        );
      });
    }, PODCAST_SESSION_HEARTBEAT_MS);

    return () => {
      clearInterval(timer);
    };
  }, [contentId, isAudioPlayingRef, sourceType]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) return;
    if (podcastSessionFinalizedRef.current) return;
    if (totalAudioSeconds <= 1) return;

    const reachedEnd =
      currentAudioSeconds >= totalAudioSeconds - 0.5 && !isAudioPlaying;
    if (!reachedEnd) return;

    podcastSessionFinalizedRef.current = true;
    const tracker = podcastSessionTrackerRef.current;
    if (!tracker && podcastSessionStartInFlightRef.current) {
      podcastSessionPendingFinalizeRef.current = true;
      return;
    }
    podcastSessionTrackerRef.current = null;
    void tracker?.end(true).catch((sessionError) => {
      console.warn(
        "[UnifiedPlayer] Failed to end podcast session:",
        sessionError,
      );
    });
  }, [
    contentId,
    currentAudioSeconds,
    isAudioPlaying,
    sourceType,
    totalAudioSeconds,
  ]);

  useEffect(() => {
    return () => {
      if (sourceType !== "podcast") return;
      if (podcastSessionFinalizedRef.current) return;
      const tracker = podcastSessionTrackerRef.current;
      podcastSessionTrackerRef.current = null;
      void tracker?.end(false).catch((sessionError) => {
        console.warn(
          "[UnifiedPlayer] Failed to close podcast session:",
          sessionError,
        );
      });
    };
  }, [contentId, sourceType]);

  return {
    sessionKey,
    recordPodcastInteraction: () => {
      if (sourceType !== "podcast") return;
      const now = Date.now();
      if (
        now - lastInteractionSnapshotMsRef.current <
        PODCAST_INTERACTION_SNAPSHOT_INTERVAL_MS
      ) {
        return;
      }
      lastInteractionSnapshotMsRef.current = now;

      void podcastSessionTrackerRef.current
        ?.recordInteraction()
        .catch((sessionError) => {
          console.warn(
            "[UnifiedPlayer] Failed to record podcast interaction:",
            sessionError,
          );
        });
    },
  };
}
