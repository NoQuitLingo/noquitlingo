import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { authService, podcastApi as sharedPodcastApi } from "@noquitlingo/api";
import {
  PODCAST_SESSION_HEARTBEAT_MS,
  isPodcastPlaybackNearCompletion,
  notifyContentProgressChanged,
  type AudioPlayerActions,
  type AudioPlayerState,
} from "@noquitlingo/shared";
import { podcastResumeSeconds } from "@noquitlingo/shared/local-data";
import type { ContentBundle } from "../../components/content/types";
import * as podcastApi from "../../api/podcast";
import {
  getDeviceId,
  getDeviceType,
  savePositionLocal,
} from "../../utils/localProgress";
import { PodcastSessionTracker } from "../../context/podcast/PodcastSessionTracker";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import type { PodcastAudioUrlSource } from "./podcastAudioSource";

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
  if (!Number.isFinite(safeDuration) || safeDuration <= 0) return null;
  return (
    podcastResumeSeconds(
      { position_seconds: Number(currentPosition) },
      safeDuration,
      "intensive",
    ) || null
  );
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
  "isPlaying" | "currentTime" | "duration" | "playbackRate" | "loopMode"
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
  audioRef: RefObject<HTMLAudioElement | null>;
  podcastAudioSource?: PodcastAudioUrlSource | null;
  desktopLocal?: boolean;
}

interface PersistPodcastPositionFromPlayerOptions {
  episodeId: number;
  position: number;
  playbackRate: number;
  durationSeconds: number;
  isFinished?: boolean;
  desktopLocal?: boolean;
  periodic?: boolean;
  savePosition?: SavePodcastPosition;
  syncPosition?: SyncPodcastPosition;
  syncCompletion?: typeof sharedPodcastApi.syncCompletionPosition;
}

export async function persistPodcastPositionFromPlayer({
  episodeId,
  position,
  playbackRate,
  durationSeconds,
  isFinished = false,
  desktopLocal = false,
  periodic = false,
  savePosition = savePositionLocal,
  syncPosition = podcastApi.syncPosition,
  syncCompletion = sharedPodcastApi.syncCompletionPosition,
}: PersistPodcastPositionFromPlayerOptions): Promise<boolean> {
  const isCurrentRuntime = authService.captureRuntimeGuard();
  const localPos = await savePosition(
    episodeId,
    position,
    playbackRate,
    isFinished,
    {
      desktopLocal,
      durationSeconds,
      ...(periodic && !isFinished && { periodic: true }),
    },
  );

  if (!isCurrentRuntime()) return false;
  if (desktopLocal) return Boolean(localPos);

  // Completion must not depend on IndexedDB or a live listening session.
  const positionToSync =
    localPos ??
    (isFinished
      ? {
          position,
          timestamp: Date.now(),
          deviceId: getDeviceId(),
          deviceType: getDeviceType(),
          playbackRate,
        }
      : null);
  if (!positionToSync) return false;

  if (isFinished) {
    await syncCompletion(episodeId, {
      position_seconds: position,
      duration_seconds: durationSeconds,
      timestamp: positionToSync.timestamp,
      device_id: positionToSync.deviceId,
      device_type: positionToSync.deviceType,
      playback_rate: playbackRate,
    });
    return true;
  }

  const progress = {
    position: positionToSync.position,
    timestamp: positionToSync.timestamp,
    deviceId: positionToSync.deviceId,
    deviceType: positionToSync.deviceType,
    playbackRate: positionToSync.playbackRate,
    isFinished,
    duration: durationSeconds,
  };
  if (periodic) await syncPosition(episodeId, progress, { periodic: true });
  else await syncPosition(episodeId, progress);
  return true;
}

export function usePodcastSessionLifecycle({
  sourceType,
  bundle,
  audioState,
  audioActions,
  audioRef,
  podcastAudioSource,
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
  const playingDownloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const podcastPlaybackRateRef = useRef(1);
  const podcastSessionWasPlayingRef = useRef(false);
  const podcastInitialSeekAppliedRef = useRef<string | null>(null);
  const podcastLastInteractionSnapshotMsRef = useRef(0);
  const prevIsPlayingRef = useRef(false);
  const downloadedEpisodeId =
    sourceType === "podcast" && podcastAudioSource === "desktop-file"
      ? Number(bundle?.metadata?.episode_id)
      : 0;

  useLayoutEffect(() => {
    if (!Number.isSafeInteger(downloadedEpisodeId) || downloadedEpisodeId <= 0)
      return;
    const isCurrentOwner = authService.captureLocalAdmissionGuard();

    // Sample before useAudioPlayer clears the element in passive cleanup.
    // Paused and completed playback already have their own checkpoints.
    return () => {
      const audio = playingDownloadAudioRef.current;
      if (
        !isCurrentOwner() ||
        podcastFinalizedRef.current ||
        !audio ||
        audio.readyState < 1
      )
        return;

      const position = audio.currentTime;
      if (!Number.isFinite(position) || position < 0) return;
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      podcastCurrentTimeRef.current = position;
      podcastPlaybackRateRef.current = audio.playbackRate;
      void persistPodcastPositionFromPlayer({
        episodeId: downloadedEpisodeId,
        position,
        playbackRate: audio.playbackRate,
        durationSeconds: Math.round(duration),
        desktopLocal,
      }).catch((error: unknown) => {
        reportWebActionFailure(error, {
          operation: "podcast.progress.intensive_exit_sync",
          severity: "warning",
        });
      });
    };
  }, [bundle?.id, desktopLocal, downloadedEpisodeId]);

  useEffect(() => {
    podcastSessionTrackerRef.current?.dispose();
    podcastSessionTrackerRef.current = null;
    podcastSessionIdRef.current = null;
    setPodcastSessionId(null);
    podcastActiveIdleUntilMsRef.current = 0;
    podcastLastPositionRef.current = 0;
    podcastIsPlayingRef.current = false;
    playingDownloadAudioRef.current = null;
    podcastPlaybackRateRef.current = 1;
    podcastFinalizedRef.current = false;
    podcastSessionWasPlayingRef.current = false;
    podcastInitialSeekAppliedRef.current = null;
    podcastLastInteractionSnapshotMsRef.current = 0;
    prevIsPlayingRef.current = false;
  }, [sourceType, bundle?.id]);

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
    playingDownloadAudioRef.current =
      downloadedEpisodeId > 0 && audioState.isPlaying ? audioRef.current : null;
    podcastPlaybackRateRef.current = audioState.playbackRate;
    if (
      audioState.isPlaying &&
      !isPodcastPlaybackNearCompletion(
        audioState.currentTime,
        audioState.duration,
      )
    ) {
      podcastFinalizedRef.current = false;
    }
  }, [
    audioRef,
    audioState.currentTime,
    audioState.duration,
    audioState.isPlaying,
    audioState.playbackRate,
    downloadedEpisodeId,
  ]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.id) return;
    if (podcastInitialSeekAppliedRef.current === bundle.id) return;
    // Autoplay can fire in the same render as loadedmetadata at time zero.
    // Check the media clock too: it can advance before the first timeupdate.
    if (
      audioState.currentTime > 0 ||
      (audioRef.current?.currentTime ?? 0) > 0
    ) {
      podcastInitialSeekAppliedRef.current = bundle.id;
      return;
    }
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
  }, [
    audioActions,
    audioRef,
    audioState.duration,
    audioState.currentTime,
    bundle,
    sourceType,
  ]);

  useEffect(() => {
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    if (sourceType !== "podcast" || !episodeId || !audioState.isPlaying) {
      return;
    }

    const isCurrentOwner = authService.captureLocalAdmissionGuard();
    const timer = window.setInterval(() => {
      const position = podcastCurrentTimeRef.current || 0;
      if (!isCurrentOwner() || position <= 0) return;

      void persistPodcastPositionFromPlayer({
        episodeId,
        position,
        playbackRate: audioState.playbackRate,
        durationSeconds: Math.round(audioState.duration || 0),
        desktopLocal,
        periodic: true,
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

    if (!podcastSessionTrackerRef.current) {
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
          if (podcastSessionTrackerRef.current !== tracker) return;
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
          if (podcastSessionTrackerRef.current !== tracker) return;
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
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    const audio = audioRef.current;
    if (sourceType !== "podcast" || !episodeId || !audio) return;
    const isCurrentRuntime = authService.captureRuntimeGuard();

    const completePlayback = () => {
      if (!isCurrentRuntime() || podcastFinalizedRef.current) return;
      podcastFinalizedRef.current = true;
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      const position = duration > 0 ? duration : audio.currentTime || 0;
      podcastCurrentTimeRef.current = position;
      podcastIsPlayingRef.current = false;

      void persistPodcastPositionFromPlayer({
        episodeId,
        position,
        playbackRate: audio.playbackRate,
        durationSeconds: Math.round(duration),
        isFinished: true,
        desktopLocal,
      })
        .then((saved) => {
          if (saved && isCurrentRuntime()) {
            notifyContentProgressChanged({
              sourceType: "podcast",
              contentId: String(episodeId),
              status: "finished",
              origin: "web",
            });
          }
        })
        .catch((error: unknown) => {
          reportWebActionFailure(error, {
            operation: "podcast.progress.intensive_completion_sync",
            severity: "warning",
          });
        });
      void finalizePodcastSession(true);
    };
    const handleTimeUpdate = () => {
      if (
        !audio.paused &&
        audioState.loopMode === "off" &&
        isPodcastPlaybackNearCompletion(audio.currentTime, audio.duration)
      ) {
        completePlayback();
      }
    };
    audio.addEventListener("ended", completePlayback);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    return () => {
      audio.removeEventListener("ended", completePlayback);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
    };
  }, [
    sourceType,
    bundle?.id,
    bundle?.metadata?.episode_id,
    audioRef,
    audioState.loopMode,
    // Resolving a downloaded source can replace the audio element while
    // keeping the same transcript and ref. Follow the element that plays.
    podcastAudioSource,
    desktopLocal,
    finalizePodcastSession,
  ]);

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
