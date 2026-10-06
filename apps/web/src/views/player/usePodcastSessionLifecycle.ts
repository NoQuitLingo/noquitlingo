import { useCallback, useEffect, useRef, useState } from "react";
import {
  PODCAST_SESSION_HEARTBEAT_MS,
  type AudioPlayerActions,
  type AudioPlayerState,
} from "@lumoralingo/shared";
import type { ContentBundle } from "../../components/content/types";
import * as podcastApi from "../../api/podcast";
import { savePositionLocal } from "../../utils/localProgress";
import { PodcastSessionTracker } from "../../context/podcast/PodcastSessionTracker";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

const PODCAST_INTENSIVE_IDLE_MS = 60_000;
const PODCAST_INTERACTION_SNAPSHOT_INTERVAL_MS = 5_000;

interface ResolvePodcastInitialSeekPositionArgs {
  currentPosition: unknown;
  duration: unknown;
  isFinished?: unknown;
}

interface ShouldHeartbeatPodcastSessionArgs {
  isPlaying: boolean;
  idleUntilMs: number;
  nowMs?: number;
  isDocumentHidden?: boolean;
}

export function resolvePodcastInitialSeekPosition({
  currentPosition,
  duration,
}: ResolvePodcastInitialSeekPositionArgs): number | null {
  const safeDuration = Number(duration || 0);
  const safePosition = Number(currentPosition || 0);

  if (!Number.isFinite(safeDuration) || safeDuration <= 0) {
    return null;
  }
  if (!Number.isFinite(safePosition) || safePosition <= 1) {
    return null;
  }
  if (safePosition >= safeDuration - 1) {
    return null;
  }

  return safePosition;
}

function isPodcastInteractionActiveAt({
  idleUntilMs,
  nowMs = Date.now(),
  isDocumentHidden = typeof document !== "undefined"
    ? Boolean(document.hidden)
    : false,
}: Omit<ShouldHeartbeatPodcastSessionArgs, "isPlaying">): boolean {
  return !isDocumentHidden && nowMs <= idleUntilMs;
}

export function shouldHeartbeatPodcastSession({
  isPlaying,
  idleUntilMs,
  nowMs = Date.now(),
  isDocumentHidden = typeof document !== "undefined"
    ? Boolean(document.hidden)
    : false,
}: ShouldHeartbeatPodcastSessionArgs): boolean {
  return (
    isPlaying ||
    isPodcastInteractionActiveAt({ idleUntilMs, nowMs, isDocumentHidden })
  );
}

type PodcastAudioState = Pick<
  AudioPlayerState,
  "isPlaying" | "currentTime" | "duration" | "playbackRate"
>;

type PodcastAudioActions = Pick<AudioPlayerActions, "seekTo">;
type SavePodcastPosition = typeof savePositionLocal;
type SyncPodcastPosition = typeof podcastApi.syncPosition;
type PodcastSessionIdentity = Awaited<
  ReturnType<PodcastSessionTracker["start"]>
>["session_id"];

interface UsePodcastSessionLifecycleOptions {
  sourceType: string | undefined;
  bundle: ContentBundle | null;
  audioState: PodcastAudioState;
  audioActions: PodcastAudioActions;
  desktopLocal?: boolean;
}

interface PersistPodcastPositionFromPlayerOptions {
  episodeId: number;
  position: number;
  playbackRate: number;
  durationSeconds: number;
  isFinished?: boolean;
  desktopLocal?: boolean;
  savePosition?: SavePodcastPosition;
  syncPosition?: SyncPodcastPosition;
}

export async function persistPodcastPositionFromPlayer({
  episodeId,
  position,
  playbackRate,
  durationSeconds,
  isFinished = false,
  desktopLocal = false,
  savePosition = savePositionLocal,
  syncPosition = podcastApi.syncPosition,
}: PersistPodcastPositionFromPlayerOptions): Promise<void> {
  const localPos = await savePosition(
    episodeId,
    position,
    playbackRate,
    isFinished,
    {
      desktopLocal,
      durationSeconds,
    },
  );

  if (!localPos || desktopLocal) return;

  await syncPosition(episodeId, {
    position: localPos.position,
    timestamp: localPos.timestamp,
    deviceId: localPos.deviceId,
    deviceType: localPos.deviceType,
    playbackRate: localPos.playbackRate,
    isFinished,
    duration: durationSeconds,
  });
}

export function usePodcastSessionLifecycle({
  sourceType,
  bundle,
  audioState,
  audioActions,
  desktopLocal = false,
}: UsePodcastSessionLifecycleOptions) {
  const podcastSessionIdRef = useRef<PodcastSessionIdentity | null>(null);
  const podcastSessionTrackerRef = useRef<PodcastSessionTracker | null>(null);
  const [podcastSessionId, setPodcastSessionId] =
    useState<PodcastSessionIdentity | null>(null);
  const podcastActiveIdleUntilMsRef = useRef(0);
  const podcastLastPositionRef = useRef<number>(0);
  const podcastFinalizedRef = useRef(false);
  const podcastCurrentTimeRef = useRef(0);
  const podcastIsPlayingRef = useRef(false);
  const podcastPlaybackRateRef = useRef(1);
  const podcastSessionWasPlayingRef = useRef(false);
  const podcastInitialSeekAppliedRef = useRef<string | null>(null);
  const podcastLastInteractionSnapshotMsRef = useRef(0);
  const prevIsPlayingRef = useRef(false);

  const markPodcastInteractionWindow = useCallback(() => {
    if (sourceType !== "podcast") return;
    const now = Date.now();
    podcastActiveIdleUntilMsRef.current = Math.max(
      podcastActiveIdleUntilMsRef.current,
      now + PODCAST_INTENSIVE_IDLE_MS,
    );
  }, [sourceType]);

  const markPodcastInteraction = useCallback(() => {
    if (sourceType !== "podcast") return;
    markPodcastInteractionWindow();

    const now = Date.now();
    if (
      now - podcastLastInteractionSnapshotMsRef.current <
      PODCAST_INTERACTION_SNAPSHOT_INTERVAL_MS
    ) {
      return;
    }
    podcastLastInteractionSnapshotMsRef.current = now;

    void podcastSessionTrackerRef.current
      ?.recordInteraction()
      .catch((error: unknown) => {
        reportWebActionFailure(error, {
          operation: "podcast.session.interaction",
          severity: "warning",
        });
      });
  }, [markPodcastInteractionWindow, sourceType]);

  const finalizePodcastSession = useCallback(
    async (isFinished: boolean) => {
      if (sourceType !== "podcast") return;

      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;

      podcastSessionIdRef.current = null;
      setPodcastSessionId(null);
      podcastSessionTrackerRef.current = null;
      podcastLastPositionRef.current = 0;

      try {
        await tracker.end(isFinished);
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "podcast.session.end",
          severity: "warning",
        });
      } finally {
        tracker.dispose();
      }
    },
    [sourceType],
  );

  useEffect(() => {
    if (sourceType !== "podcast") return;
    if (audioState.isPlaying) {
      markPodcastInteractionWindow();
    }
  }, [
    sourceType,
    audioState.isPlaying,
    audioState.currentTime,
    markPodcastInteractionWindow,
  ]);

  useEffect(() => {
    podcastCurrentTimeRef.current = audioState.currentTime || 0;
    podcastIsPlayingRef.current = audioState.isPlaying;
    podcastPlaybackRateRef.current = audioState.playbackRate;
  }, [audioState.currentTime, audioState.isPlaying, audioState.playbackRate]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.id) return;
    if (podcastInitialSeekAppliedRef.current === bundle.id) return;
    if (!audioState.duration || audioState.duration <= 0) return;
    // A restored transcript has no cursor. Do not consume the one-shot resume
    // before the independently owned position has actually arrived.
    if (typeof bundle.metadata?.position_seconds !== "number") return;

    // Intensive mode should resume from the latest mid-track position even if
    // the episode was fully completed on a previous pass.
    const initialSeekPosition = resolvePodcastInitialSeekPosition({
      currentPosition: bundle.metadata?.position_seconds,
      duration: audioState.duration,
      isFinished: bundle.metadata?.is_finished,
    });

    if (initialSeekPosition !== null) {
      audioActions.seekTo(initialSeekPosition);
      podcastCurrentTimeRef.current = initialSeekPosition;
      podcastLastPositionRef.current = initialSeekPosition;
    }

    podcastInitialSeekAppliedRef.current = bundle.id;
  }, [audioActions, audioState.duration, bundle, sourceType]);

  useEffect(() => {
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    if (sourceType !== "podcast" || !episodeId || !audioState.isPlaying) {
      return;
    }

    const timer = window.setInterval(() => {
      const position = podcastCurrentTimeRef.current || 0;
      if (position <= 0) return;

      void persistPodcastPositionFromPlayer({
        episodeId,
        position,
        playbackRate: audioState.playbackRate,
        durationSeconds: Math.round(audioState.duration || 0),
        desktopLocal,
      }).catch((error: unknown) => {
        reportWebActionFailure(error, {
          operation: "podcast.progress.intensive_sync",
          severity: "warning",
        });
      });
    }, 5000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    audioState.isPlaying,
    audioState.playbackRate,
    audioState.duration,
    desktopLocal,
  ]);

  useEffect(() => {
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    if (sourceType !== "podcast" || !episodeId) {
      prevIsPlayingRef.current = audioState.isPlaying;
      return;
    }

    const justPaused = prevIsPlayingRef.current && !audioState.isPlaying;
    prevIsPlayingRef.current = audioState.isPlaying;
    if (!justPaused) return;

    const tracker = podcastSessionTrackerRef.current;
    if (tracker) {
      void tracker.ingest("pause").catch((error: unknown) => {
        reportWebActionFailure(error, {
          operation: "podcast.session.intensive_pause",
          severity: "warning",
        });
      });
    }

    const pauseAt = Date.now();
    podcastActiveIdleUntilMsRef.current = pauseAt;

    const position = podcastCurrentTimeRef.current || 0;
    if (position <= 0) return;

    void persistPodcastPositionFromPlayer({
      episodeId,
      position,
      playbackRate: audioState.playbackRate,
      durationSeconds: Math.round(audioState.duration || 0),
      desktopLocal,
    }).catch((error: unknown) => {
      reportWebActionFailure(error, {
        operation: "podcast.progress.intensive_pause_sync",
        severity: "warning",
      });
    });
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    audioState.isPlaying,
    audioState.playbackRate,
    audioState.duration,
    desktopLocal,
  ]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.metadata?.episode_id) {
      return;
    }

    if (!audioState.isPlaying) return;

    if (podcastFinalizedRef.current) return;

    const canStartTracking =
      audioState.isPlaying || (podcastCurrentTimeRef.current || 0) > 0;

    if (!canStartTracking) return;

    if (!podcastSessionIdRef.current) {
      const tracker = new PodcastSessionTracker({
        episodeId: bundle.metadata.episode_id as number,
        listeningMode: "intensive",
        getSnapshot: () => ({
          positionSeconds: podcastCurrentTimeRef.current || 0,
          playbackRate: podcastPlaybackRateRef.current || 1,
          isPlaying: podcastIsPlayingRef.current,
          isInteracting: isPodcastInteractionActiveAt({
            idleUntilMs: podcastActiveIdleUntilMsRef.current,
          }),
        }),
      });

      podcastSessionTrackerRef.current = tracker;

      void tracker
        .start()
        .then((res) => {
          podcastSessionIdRef.current = res.session_id;
          setPodcastSessionId(res.session_id);
          podcastLastPositionRef.current = podcastCurrentTimeRef.current || 0;

          if (audioState.isPlaying) {
            void tracker.ingest("manual").catch((error: unknown) => {
              reportWebActionFailure(error, {
                operation: "podcast.session.intensive_resume_anchor",
                severity: "warning",
              });
            });
          }
        })
        .catch((error: unknown) => {
          podcastSessionTrackerRef.current = null;
          reportWebActionFailure(error, {
            operation: "podcast.session.intensive_start",
            severity: "warning",
          });
        });
    }
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    audioState.isPlaying,
    audioState.playbackRate,
  ]);

  useEffect(() => {
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    if (sourceType !== "podcast" || !episodeId) {
      podcastSessionWasPlayingRef.current = audioState.isPlaying;
      return;
    }

    const justResumed =
      !podcastSessionWasPlayingRef.current && audioState.isPlaying;
    podcastSessionWasPlayingRef.current = audioState.isPlaying;
    if (!justResumed) return;

    const tracker = podcastSessionTrackerRef.current;
    if (!tracker) return;

    void tracker.ingest("manual").catch((error: unknown) => {
      reportWebActionFailure(error, {
        operation: "podcast.session.intensive_resume_anchor",
        severity: "warning",
      });
    });
  }, [sourceType, bundle?.metadata?.episode_id, audioState.isPlaying]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.metadata?.episode_id) {
      return;
    }

    if (!podcastSessionId) {
      return;
    }

    const timer = window.setInterval(() => {
      if (
        !shouldHeartbeatPodcastSession({
          isPlaying: podcastIsPlayingRef.current,
          idleUntilMs: podcastActiveIdleUntilMsRef.current,
        })
      ) {
        return;
      }
      podcastLastPositionRef.current = podcastCurrentTimeRef.current || 0;

      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;
      void tracker.ingest("heartbeat").catch((error: unknown) => {
        reportWebActionFailure(error, {
          operation: "podcast.session.intensive_heartbeat",
          severity: "warning",
        });
      });
    }, PODCAST_SESSION_HEARTBEAT_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [sourceType, bundle?.metadata?.episode_id, podcastSessionId]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.metadata?.episode_id) {
      return;
    }

    const duration =
      audioState.duration || Number(bundle.metadata?.duration_seconds || 0);
    const reachedEnd =
      duration > 0 &&
      audioState.currentTime >= duration - 0.5 &&
      !audioState.isPlaying;

    if (reachedEnd && !podcastFinalizedRef.current) {
      podcastFinalizedRef.current = true;
      void finalizePodcastSession(true);
    }
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    bundle?.metadata?.duration_seconds,
    audioState.currentTime,
    audioState.duration,
    audioState.isPlaying,
    finalizePodcastSession,
  ]);

  useEffect(() => {
    podcastSessionTrackerRef.current?.dispose();
    podcastSessionTrackerRef.current = null;
    podcastSessionIdRef.current = null;
    setPodcastSessionId(null);
    podcastActiveIdleUntilMsRef.current = 0;
    podcastLastPositionRef.current = 0;
    podcastIsPlayingRef.current = false;
    podcastPlaybackRateRef.current = 1;
    podcastFinalizedRef.current = false;
    podcastSessionWasPlayingRef.current = false;
    podcastInitialSeekAppliedRef.current = null;
    podcastLastInteractionSnapshotMsRef.current = 0;
  }, [sourceType, bundle?.id]);

  useEffect(() => {
    if (sourceType !== "podcast") return;

    const handleBeforeUnload = () => {
      podcastSessionTrackerRef.current?.sendBeacon("pagehide", false);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return;
      podcastSessionTrackerRef.current?.sendBeacon("hidden", false);
    };

    const handlePageHide = () => {
      podcastSessionTrackerRef.current?.sendBeacon("pagehide", false);
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [sourceType]);

  useEffect(() => {
    return () => {
      if (sourceType !== "podcast") return;
      if (podcastFinalizedRef.current) return;
      void finalizePodcastSession(false);
    };
  }, [sourceType, bundle?.id, finalizePodcastSession]);

  return {
    markPodcastInteraction,
    podcastSessionId,
  };
}
