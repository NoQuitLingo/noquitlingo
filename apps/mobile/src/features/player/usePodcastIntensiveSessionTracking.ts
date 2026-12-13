import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { PodcastSessionTracker } from "../../services/PodcastSessionTracker";
import type { UnifiedSourceType } from "./unifiedPlayerTypes";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { PODCAST_SESSION_HEARTBEAT_MS } from "./unifiedPlayerUtils";

const PODCAST_INTERACTION_SNAPSHOT_INTERVAL_MS = 5_000;

type UsePodcastIntensiveSessionTrackingOptions = {
  sourceType: UnifiedSourceType | null;
  contentId?: string | null;
  isAudioPlaying: boolean;
  isFinished?: () => boolean;
  audioPositionSecondsRef: RefObject<number>;
  audioPlaybackRateRef: RefObject<number>;
  isAudioPlayingRef: RefObject<boolean>;
};

export function usePodcastIntensiveSessionTracking({
  sourceType,
  contentId,
  isAudioPlaying,
  isFinished,
  audioPlaybackRateRef,
  audioPositionSecondsRef,
  isAudioPlayingRef,
}: UsePodcastIntensiveSessionTrackingOptions) {
  const podcastSessionTrackerRef = useRef<PodcastSessionTracker | null>(null);
  const podcastWasPlayingRef = useRef(false);
  const lastInteractionSnapshotMsRef = useRef(0);
  const [sessionKey, setSessionKey] = useState<string | null>(null);

  useEffect(() => {
    podcastSessionTrackerRef.current = null;
    podcastWasPlayingRef.current = false;
    lastInteractionSnapshotMsRef.current = 0;
    setSessionKey(null);
  }, [contentId, sourceType]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) return;
    const episodeId = Number(contentId);
    if (!Number.isFinite(episodeId) || episodeId <= 0) return;
    if (!isAudioPlaying || podcastSessionTrackerRef.current) return;

    // A late start belongs to this play attempt, even if the same episode
    // has already finished and started again.
    let cancelled = false;
    let finishedOnClose = false;
    const tracker = new PodcastSessionTracker({
      episodeId,
      listeningMode: "intensive",
      getSnapshot: () => ({
        positionSeconds: audioPositionSecondsRef.current || 0,
        playbackRate: audioPlaybackRateRef.current,
        isPlaying: isAudioPlayingRef.current,
      }),
    });

    void tracker
      .start()
      .then((response) => {
        if (cancelled) return tracker.end(finishedOnClose);
        setSessionKey(`podcast-session:${response.session_id}`);
        podcastSessionTrackerRef.current = tracker;
        return tracker.ingest("manual");
      })
      .catch((sessionError) => {
        if (cancelled) return;
        reportMobileActionFailure(sessionError, {
          operation: "podcast.intensive_session.start",
          severity: "warning",
        });
      });

    return () => {
      cancelled = true;
      finishedOnClose = Boolean(isFinished?.());
    };
  }, [
    audioPlaybackRateRef,
    audioPositionSecondsRef,
    contentId,
    isAudioPlaying,
    isAudioPlayingRef,
    isFinished,
    sourceType,
  ]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) {
      podcastWasPlayingRef.current = isAudioPlaying;
      return;
    }

    const justPaused = podcastWasPlayingRef.current && !isAudioPlaying;
    podcastWasPlayingRef.current = isAudioPlaying;
    if (!justPaused || isFinished?.()) return;

    const tracker = podcastSessionTrackerRef.current;
    if (!tracker) return;
    void tracker.ingest("pause").catch((sessionError) => {
      reportMobileActionFailure(sessionError, {
        operation: "podcast.intensive_session.pause",
        severity: "warning",
      });
    });
  }, [contentId, isAudioPlaying, isFinished, sourceType]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) return;

    const timer = setInterval(() => {
      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;
      const shouldHeartbeat =
        isAudioPlayingRef.current || tracker.isInteractionActive();
      if (!shouldHeartbeat) return;
      void tracker.ingest("heartbeat").catch((sessionError) => {
        reportMobileActionFailure(sessionError, {
          operation: "podcast.intensive_session.heartbeat",
          severity: "warning",
        });
      });
    }, PODCAST_SESSION_HEARTBEAT_MS);

    return () => {
      clearInterval(timer);
    };
  }, [contentId, isAudioPlayingRef, sourceType]);

  useEffect(() => {
    if (sourceType !== "podcast" || !contentId) return;
    if (isAudioPlaying || !isFinished?.()) return;

    const tracker = podcastSessionTrackerRef.current;
    podcastSessionTrackerRef.current = null;
    void tracker?.end(true).catch((sessionError) => {
      reportMobileActionFailure(sessionError, {
        operation: "podcast.intensive_session.complete",
        severity: "warning",
      });
    });
  }, [contentId, isAudioPlaying, isFinished, sourceType]);

  useEffect(() => {
    return () => {
      if (sourceType !== "podcast") return;
      const tracker = podcastSessionTrackerRef.current;
      podcastSessionTrackerRef.current = null;
      void tracker?.end(Boolean(isFinished?.())).catch((sessionError) => {
        reportMobileActionFailure(sessionError, {
          operation: "podcast.intensive_session.close",
          severity: "warning",
        });
      });
    };
  }, [contentId, isFinished, sourceType]);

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
          reportMobileActionFailure(sessionError, {
            operation: "podcast.intensive_session.interaction",
            severity: "warning",
          });
        });
    },
  };
}
