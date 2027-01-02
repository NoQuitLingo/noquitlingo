import { useCallback, useEffect, useRef, useState } from "react";
import { authService } from "@noquitlingo/api";
import {
  observeMobileActualAudio,
  mobileUsageActivity,
  type MobileActiveAudio,
} from "../../telemetry/invitationActivity";
import { readExpoActualPlaying } from "../../telemetry/nativePlayingTime";
import type { PodcastAlignmentWindow } from "@noquitlingo/shared";
import { message as describeMessage } from "@noquitlingo/i18n";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";

import { showNativeNotice } from "../../components/ui/nativeNotice";
import { trackEvent } from "../../utils/analyticsTracker";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import {
  mobileAudioOwnership,
  type MobileAudioOwnershipLease,
} from "../../services/MobileAudioOwnership";
import { podcastResumeSeconds } from "@noquitlingo/shared/local-data";
import { createPodcastResumeDurationProbe } from "../../services/podcastResumePosition";
import { intensivePodcastSource } from "../podcast/podcastPlaybackCache";
import type { UnifiedSourceType } from "./unifiedPlayerTypes";
import { clamp } from "./unifiedPlayerUtils";
import {
  getInlineExpoAudioEffectivePositionMillis,
  getInlineExpoAudioPositionBucket,
  getInlineExpoAudioSeekTargetMillis,
  getInlineExpoAudioStatusCommitDecision,
  INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS,
  type InlineExpoAudioStatusCommitSnapshot,
} from "./inlineExpoAudioPlayerTiming";

const OPTIMISTIC_AUDIO_STATE_MS = 900;
const SEEK_LANDING_TOLERANCE_MS = 450;
let nextInlineAudioOwnerId = 0;

type UseInlineExpoAudioPlayerOptions = {
  sourceType: UnifiedSourceType | null;
  contentId?: string | null;
  playbackUrl: string | null;
  podcastCacheScope?: string | null;
  sessionKey: string | null;
  fallbackDurationSeconds?: number;
  initialPositionSeconds?: number;
  savedPodcastDurationSeconds?: number;
  onPodcastPlayback?: (
    observation: InlineAudioObservation,
    ended: boolean,
  ) => void;
  onResetReplay: () => void;
};

export type InlineAudioObservation = {
  sessionKey: string;
  positionSeconds: number;
  durationSeconds: number;
  playbackRate?: number;
};

function readAudioDurationMillis(seconds: number) {
  const millis = seconds * 1000;
  return Number.isFinite(millis) && millis > 1 ? millis : 0;
}

const isUnloadedFailureStatus = (status: AudioStatus) => {
  if (status.isLoaded) return false;
  const playbackState = status.playbackState?.toLowerCase?.() || "";
  const waitingReason = status.reasonForWaitingToPlay?.toLowerCase?.() || "";
  return (
    playbackState.includes("fail") ||
    playbackState.includes("error") ||
    waitingReason.includes("fail") ||
    waitingReason.includes("error")
  );
};

export function useInlineExpoAudioPlayer({
  sourceType,
  contentId,
  playbackUrl,
  podcastCacheScope = null,
  sessionKey,
  fallbackDurationSeconds,
  initialPositionSeconds = 0,
  savedPodcastDurationSeconds = 0,
  onPodcastPlayback,
  onResetReplay,
}: UseInlineExpoAudioPlayerOptions) {
  const [isAudioReady, setIsAudioReady] = useState(false);
  const [audioPlaybackRate, setAppliedRate] = useState(1);
  const audioPlaybackRateRef = useRef(1);
  const podcastPlaybackRef = useRef<"paused" | "requested" | "ended">("paused");
  const [supportsRecentAudio, setSupportsRecentAudio] = useState(false);
  const [audioLoadFailed, setAudioLoadFailed] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isAudioBuffering, setIsAudioBuffering] = useState(false);
  const [
    {
      positionMillis: audioPositionMillis,
      durationMillis: audioDurationMillis,
    },
    setAudioClock,
  ] = useState({ positionMillis: 0, durationMillis: 0 });
  const [reloadGeneration, setReloadGeneration] = useState(0);

  // Resume is a seed for a new recording session, never a live seek command.
  const resumeSeedRef = useRef({
    position: initialPositionSeconds,
    savedPodcastDuration: savedPodcastDurationSeconds,
  });
  resumeSeedRef.current = {
    position: initialPositionSeconds,
    savedPodcastDuration: savedPodcastDurationSeconds,
  };
  // A renewed audiobook grant is not a new recording. Use it on explicit
  // retry; denial or a changed admitted session still retires the handle.
  // External Podcast sources retain their URL-bound replacement behavior.
  const playbackUrlRef = useRef(playbackUrl);
  playbackUrlRef.current = playbackUrl;
  const playbackAvailable = Boolean(playbackUrl);
  const podcastPlaybackUrl = sourceType === "podcast" ? playbackUrl : null;
  const audioObservationRef = useRef<InlineAudioObservation | null>(null);
  const soundRef = useRef<AudioPlayer | null>(null);
  const invitationAudioRef = useRef<MobileActiveAudio | null>(null);
  const learningAttemptRef = useRef<ReturnType<
    typeof mobileUsageActivity.beginAttempt
  > | null>(null);
  const observeCurrentAudioRef = useRef<() => void>(() => {});
  const ownershipLeaseRef = useRef<MobileAudioOwnershipLease | null>(null);
  const claimPlaybackRef = useRef<(() => Promise<boolean>) | null>(null);
  const ownershipIdRef = useRef(`unified-inline:${++nextInlineAudioOwnerId}`);
  const soundStatusSubscriptionRef = useRef<{ remove: () => void } | null>(
    null,
  );
  const audioPositionSecondsRef = useRef(0);
  const audioDurationMillisRef = useRef(0);
  const fallbackDurationMillisRef = useRef(1);
  const isAudioPlayingRef = useRef(false);
  const audioFailureReportedRef = useRef(false);
  const committedAudioStatusRef = useRef<InlineExpoAudioStatusCommitSnapshot>({
    positionBucket: 0,
    durationMillis: 0,
    isPlaying: false,
    isBuffering: false,
  });
  const optimisticPlaybackRef = useRef<{
    isPlaying: boolean;
    until: number;
  } | null>(null);
  const optimisticSeekRef = useRef<{
    positionMillis: number;
    until: number;
  } | null>(null);

  const currentAudioSeconds = audioPositionMillis / 1000;
  const totalAudioSeconds = audioDurationMillis / 1000;
  const playbackProgressPercent =
    audioDurationMillis > 0
      ? clamp((audioPositionMillis / audioDurationMillis) * 100, 0, 100)
      : 0;

  useEffect(() => {
    fallbackDurationMillisRef.current = Math.max(
      1,
      (fallbackDurationSeconds || 0) * 1000,
    );
  }, [fallbackDurationSeconds]);

  useEffect(() => {
    isAudioPlayingRef.current = isAudioPlaying;
  }, [isAudioPlaying]);

  const hasAudioPlayer = useCallback(() => Boolean(soundRef.current), []);
  // Read just the native playhead at word boundaries. During a pending seek
  // the displayed position, not a stale pre-seek native sample, is authoritative.
  const readPlaybackPosition = useCallback(() => {
    const seek = optimisticSeekRef.current;
    const live = soundRef.current?.currentTime;
    if (
      seek &&
      Date.now() <= seek.until &&
      (live === undefined ||
        Math.abs(live * 1000 - seek.positionMillis) >=
          SEEK_LANDING_TOLERANCE_MS)
    ) {
      return seek.positionMillis / 1000;
    }
    return live;
  }, []);
  // A sentence wake updates presentation only. Progress is still owned by native status events.
  const syncTranscriptPosition = useCallback((seconds: number) => {
    setAudioClock((previous) => ({
      ...previous,
      positionMillis: seconds * 1000,
    }));
  }, []);
  const observeAudio = useCallback(() => {
    const player = soundRef.current;
    return {
      ready: player?.isLoaded ?? false,
      playing: player?.playing ?? false,
      position: player?.currentTime ?? 0,
      duration: player?.duration ?? 0,
      speed: player?.playbackRate ?? 1,
    };
  }, []);

  const setAudioPlaybackRate = useCallback((rate: number) => {
    const player = soundRef.current;
    if (!player) return false;

    const safeRate = clamp(Number.isFinite(rate) ? rate : 1, 0.25, 2);
    try {
      player.shouldCorrectPitch = true;
      player.setPlaybackRate(safeRate);
      audioPlaybackRateRef.current = safeRate;
      setAppliedRate(safeRate);
      return true;
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "player.audio.playback_rate.change",
      });
      showNativeNotice({
        message: describeMessage("player:errors.playbackRate"),
        tone: "warning",
        dedupeKey: "unified-player-rate-failed",
      });
      return false;
    }
  }, []);

  const pauseAudio = useCallback(async () => {
    if (!soundRef.current) return false;
    const previousPlaying = isAudioPlayingRef.current;
    setIsAudioPlaying(false);
    isAudioPlayingRef.current = false;
    if (podcastPlaybackRef.current === "requested")
      podcastPlaybackRef.current = "paused";
    setIsAudioBuffering(false);
    committedAudioStatusRef.current = {
      ...committedAudioStatusRef.current,
      isPlaying: false,
      isBuffering: false,
    };
    optimisticPlaybackRef.current = {
      isPlaying: false,
      until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
    };
    try {
      await Promise.resolve(soundRef.current.pause());
      return true;
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "player.audio.pause",
      });
      optimisticPlaybackRef.current = null;
      setIsAudioPlaying(previousPlaying);
      isAudioPlayingRef.current = previousPlaying;
      if (previousPlaying) podcastPlaybackRef.current = "requested";
      committedAudioStatusRef.current = {
        ...committedAudioStatusRef.current,
        isPlaying: previousPlaying,
      };
      showNativeNotice({
        message: describeMessage("player:errors.pauseAudio"),
        tone: "warning",
        dedupeKey: "unified-player-pause-failed",
      });
      return false;
    }
  }, []);

  const resumeAudio = useCallback(
    async (reason: "resume" | "play" = "resume") => {
      const player = soundRef.current;
      if (!player) return false;
      if (reason === "play") {
        if (
          !(await claimPlaybackRef.current?.()) ||
          soundRef.current !== player
        )
          return false;
      }
      if (!ownershipLeaseRef.current?.isCurrent()) return false;
      if (isAudioPlayingRef.current) return true;
      if (sourceType && !learningAttemptRef.current) {
        learningAttemptRef.current = mobileUsageActivity.beginAttempt(
          sourceType,
          authService.captureLocalAdmissionGuard(),
        );
        observeCurrentAudioRef.current();
      }
      const previousPlaying = isAudioPlayingRef.current;
      setIsAudioPlaying(true);
      isAudioPlayingRef.current = true;
      setIsAudioBuffering(false);
      committedAudioStatusRef.current = {
        ...committedAudioStatusRef.current,
        isPlaying: true,
        isBuffering: false,
      };
      optimisticPlaybackRef.current = {
        isPlaying: true,
        until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
      };
      try {
        if (sourceType === "podcast") podcastPlaybackRef.current = "requested";
        await Promise.resolve(player.play());
        return true;
      } catch (error) {
        podcastPlaybackRef.current = "paused";
        reportMobileActionFailure(error, {
          operation: "player.audio.play",
        });
        optimisticPlaybackRef.current = null;
        setIsAudioPlaying(previousPlaying);
        isAudioPlayingRef.current = previousPlaying;
        committedAudioStatusRef.current = {
          ...committedAudioStatusRef.current,
          isPlaying: previousPlaying,
        };
        showNativeNotice({
          message: describeMessage("player:errors.playAudio"),
          tone: "warning",
          dedupeKey: "unified-player-play-failed",
        });
        return false;
      }
    },
    [sourceType],
  );

  const seekAudio = useCallback(
    async (seconds: number, reason: "manual" | "replay" = "manual") => {
      const player = soundRef.current;
      if (!player) return false;
      const previousPlayback = podcastPlaybackRef.current;
      if (!isAudioPlayingRef.current) podcastPlaybackRef.current = "paused";
      const previousPositionMillis = Math.max(
        0,
        audioPositionSecondsRef.current * 1000,
      );
      const previousCommittedStatus = committedAudioStatusRef.current;
      const nextMillis = getInlineExpoAudioSeekTargetMillis({
        targetSeconds: seconds,
        audioDurationMillis: audioDurationMillisRef.current,
        fallbackDurationMillis: fallbackDurationMillisRef.current,
      });
      setAudioClock((previous) => ({
        ...previous,
        positionMillis: nextMillis,
      }));
      audioPositionSecondsRef.current = nextMillis / 1000;
      if (audioObservationRef.current) {
        audioObservationRef.current = {
          ...audioObservationRef.current,
          positionSeconds: nextMillis / 1000,
        };
      }
      setIsAudioBuffering(false);
      committedAudioStatusRef.current = {
        ...committedAudioStatusRef.current,
        positionBucket: getInlineExpoAudioPositionBucket(nextMillis),
        isBuffering: false,
      };
      optimisticSeekRef.current = {
        positionMillis: nextMillis,
        until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
      };

      try {
        await player.seekTo(nextMillis / 1000);
        if (soundRef.current !== player) return false;
      } catch (error) {
        if (soundRef.current !== player) return false;
        podcastPlaybackRef.current = previousPlayback;
        reportMobileActionFailure(error, {
          operation:
            reason === "manual" ? "player.audio.seek" : "player.audio.replay",
          severity: reason === "manual" ? "error" : "warning",
        });
        optimisticSeekRef.current = null;
        setAudioClock((previous) => ({
          ...previous,
          positionMillis: previousPositionMillis,
        }));
        audioPositionSecondsRef.current = previousPositionMillis / 1000;
        if (audioObservationRef.current) {
          audioObservationRef.current = {
            ...audioObservationRef.current,
            positionSeconds: previousPositionMillis / 1000,
          };
        }
        committedAudioStatusRef.current = previousCommittedStatus;
        if (reason === "manual") {
          showNativeNotice({
            message: describeMessage("player:errors.seekAudio"),
            tone: "warning",
            dedupeKey: "unified-player-seek-failed",
          });
        }
        return false;
      }
      if (reason === "manual") {
        onResetReplay();
        trackEvent({
          event_name: "unified_player_seek",
          module: "player",
          action: "seek",
          source_type: sourceType || undefined,
          content_id: contentId,
          position_seconds: nextMillis / 1000,
        });
      }
      return true;
    },
    [contentId, onResetReplay, sourceType],
  );

  const stopOwnedPlayer = useCallback(async (revoked = false) => {
    learningAttemptRef.current?.dispose();
    learningAttemptRef.current = null;
    observeCurrentAudioRef.current = () => {};
    invitationAudioRef.current?.dispose();
    invitationAudioRef.current = null;
    const sound = soundRef.current;
    soundRef.current = null;
    soundStatusSubscriptionRef.current?.remove();
    soundStatusSubscriptionRef.current = null;
    setIsAudioPlaying(false);
    isAudioPlayingRef.current = false;
    setIsAudioBuffering(false);
    setIsAudioReady(false);
    if (revoked) setAudioLoadFailed(true);
    if (sound) {
      try {
        await Promise.resolve(sound.pause());
      } catch {
        // Still remove a handle whose native pause lost a teardown race.
      } finally {
        try {
          sound.remove();
        } catch {
          // The native runtime may already have detached the handle.
        }
      }
    }
  }, []);

  const toggleAudioPlay = useCallback(async () => {
    if (!soundRef.current || !sourceType || !contentId) {
      return;
    }
    if (isAudioPlaying) {
      await pauseAudio();
      trackEvent({
        event_name: "unified_player_pause",
        module: "player",
        action: "pause",
        source_type: sourceType,
        content_id: contentId,
        position_seconds: currentAudioSeconds,
      });
      return;
    }

    // Expo keeps both native players at EOF. A manual seek after the end
    // already selected a new start and must take precedence over rewinding.
    if (
      podcastPlaybackRef.current === "ended" &&
      !(await seekAudio(0, "replay"))
    )
      return;
    if (!(await resumeAudio("play"))) return;
    trackEvent({
      event_name: "unified_player_play",
      module: "player",
      action: "play",
      source_type: sourceType,
      content_id: contentId,
      position_seconds: audioPositionSecondsRef.current,
    });
  }, [
    contentId,
    currentAudioSeconds,
    isAudioPlaying,
    pauseAudio,
    resumeAudio,
    seekAudio,
    sourceType,
  ]);

  useEffect(() => {
    let cancelled = false;
    const playbackUrl = playbackUrlRef.current;
    const observation = audioObservationRef.current;
    const seed = resumeSeedRef.current;
    const initialPosition =
      sourceType === "audiobook" && observation?.sessionKey === sessionKey
        ? observation.positionSeconds
        : seed.position;
    const resumeDuration =
      sourceType === "podcast" && initialPosition > 0
        ? createPodcastResumeDurationProbe()
        : null;

    const setupAudio = async () => {
      const localIdentityCurrent = authService.captureLocalAdmissionGuard();
      if (!sourceType || !contentId || !playbackUrl || !sessionKey) {
        setIsAudioReady(false);
        setIsAudioBuffering(false);
        onResetReplay();
        return;
      }

      let lease: MobileAudioOwnershipLease | null = null;
      let claimInFlight: Promise<boolean> | null = null;
      // Opening Podcast Intensive may prepare/seek a paused player, but must
      // not displace an audiobook (or another playing owner) without Play.
      const isAdmitted = () =>
        !cancelled && localIdentityCurrent() && (lease?.isCurrent() ?? true);
      const claim = async () => {
        if (!isAdmitted()) return false;
        const acquired = await mobileAudioOwnership.claim({
          kind: "unified-intensive",
          ownerId: ownershipIdRef.current,
          pause: async () => {
            if (soundRef.current && !(await pauseAudio()))
              throw new Error("Could not pause audio");
          },
          beforeRetire: () => invitationAudioRef.current?.dispose(),
          stop: () => stopOwnedPlayer(true),
        });
        if (!isAdmitted() || !acquired.isCurrent()) {
          acquired.release();
          return false;
        }
        lease = acquired;
        ownershipLeaseRef.current = acquired;
        return true;
      };
      claimPlaybackRef.current = () => {
        if (lease?.isCurrent()) return Promise.resolve(true);
        return (claimInFlight ??= claim().finally(() => {
          claimInFlight = null;
        }));
      };
      if (sourceType !== "podcast" && !(await claimPlaybackRef.current()))
        return;
      await stopOwnedPlayer(false);
      if (!isAdmitted()) return;

      setIsAudioReady(false);
      setAudioLoadFailed(false);
      audioFailureReportedRef.current = false;
      setIsAudioBuffering(true);
      setAudioClock({ positionMillis: 0, durationMillis: 0 });
      audioPositionSecondsRef.current = 0;
      audioDurationMillisRef.current = 0;
      audioPlaybackRateRef.current = 1;
      podcastPlaybackRef.current = "paused";
      setIsAudioPlaying(false);
      isAudioPlayingRef.current = false;
      committedAudioStatusRef.current = {
        positionBucket: 0,
        durationMillis: 0,
        isPlaying: false,
        isBuffering: true,
      };
      optimisticPlaybackRef.current = null;
      optimisticSeekRef.current = null;

      const commitAudioLoadFailure = (error: unknown) => {
        if (!audioFailureReportedRef.current) {
          audioFailureReportedRef.current = true;
          reportMobileActionFailure(error, { operation: "player.audio.load" });
        }
        optimisticPlaybackRef.current = null;
        optimisticSeekRef.current = null;
        setIsAudioReady(false);
        setAudioLoadFailed(true);
        setIsAudioBuffering(false);
        setIsAudioPlaying(false);
        isAudioPlayingRef.current = false;
        invitationAudioRef.current?.status(false, false);
        committedAudioStatusRef.current = {
          ...committedAudioStatusRef.current,
          isPlaying: false,
          isBuffering: false,
        };
        onResetReplay();
      };
      const nativeLoadFailure = { code: "native_audio_load_failed" };
      let pendingSound: AudioPlayer | null = null;
      let pendingSubscription: { remove: () => void } | null = null;
      let failedBeforeInstall = false;
      try {
        const sound = createAudioPlayer(
          sourceType === "podcast"
            ? intensivePodcastSource(playbackUrl, contentId, podcastCacheScope)
            : { uri: playbackUrl },
          {
            updateInterval: INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS,
            enableRecentAudio: sourceType === "podcast",
          },
        );
        pendingSound = sound;
        const subscription = sound.addListener(
          "playbackStatusUpdate",
          (status: AudioStatus) => {
            if (!isAdmitted()) return;
            // Android reports a native source error separately from the idle
            // playback state. Do not leave the optimistic Play state active.
            if (
              (status as AudioStatus & { podcastCacheRecovering?: boolean })
                .podcastCacheRecovering
            ) {
              setIsAudioBuffering(true);
              return;
            }
            if (status.error || isUnloadedFailureStatus(status)) {
              if (pendingSound) {
                failedBeforeInstall = true;
                resumeDuration?.cancel();
              } else commitAudioLoadFailure(nativeLoadFailure);
              return;
            }
            if (pendingSound) {
              if (status.isLoaded) resumeDuration?.observe(status.duration);
              return;
            }
            invitationAudioRef.current?.status(
              status.isLoaded && status.playing && !status.isBuffering,
              !status.isLoaded || status.playing || status.isBuffering,
            );
            if (!status.isLoaded) return;
            setIsAudioReady(true);
            setAudioLoadFailed(false);
            audioFailureReportedRef.current = false;
            const now = Date.now();
            const podcastRequested =
              sourceType === "podcast" &&
              podcastPlaybackRef.current === "requested" &&
              lease?.isCurrent() === true;
            const podcastEnded =
              podcastRequested && Boolean(status.didJustFinish);
            if (podcastEnded) {
              optimisticPlaybackRef.current = null;
              optimisticSeekRef.current = null;
              podcastPlaybackRef.current = "ended";
            }
            const playbackOverride = optimisticPlaybackRef.current;
            let nextIsPlaying = Boolean(
              !podcastEnded && lease?.isCurrent() && status.playing,
            );
            if (playbackOverride) {
              if (
                playbackOverride.isPlaying === status.playing ||
                now > playbackOverride.until
              ) {
                optimisticPlaybackRef.current = null;
                nextIsPlaying = status.playing;
              } else {
                nextIsPlaying = playbackOverride.isPlaying;
              }
            }
            const keepOptimisticControlState =
              Boolean(playbackOverride && now <= playbackOverride.until) ||
              Boolean(
                optimisticSeekRef.current &&
                now <= optimisticSeekRef.current.until,
              );
            const nextIsBuffering = keepOptimisticControlState
              ? false
              : status.isBuffering;
            isAudioPlayingRef.current = nextIsPlaying;
            const seekOverride = optimisticSeekRef.current;
            const nativePositionMillis = status.currentTime * 1000;
            let optimisticSeekActive = false;
            let optimisticSeekPositionMillis: number | null = null;
            if (seekOverride) {
              const reachedSeekTarget =
                Math.abs(nativePositionMillis - seekOverride.positionMillis) <
                SEEK_LANDING_TOLERANCE_MS;
              if (reachedSeekTarget || now > seekOverride.until) {
                optimisticSeekRef.current = null;
              } else {
                optimisticSeekActive = true;
                optimisticSeekPositionMillis = seekOverride.positionMillis;
              }
            }
            const displayPositionMillis =
              getInlineExpoAudioEffectivePositionMillis({
                nativePositionMillis,
                optimisticSeekPositionMillis,
                optimisticSeekActive,
              });
            audioPositionSecondsRef.current = displayPositionMillis / 1000;
            const durationMillis =
              readAudioDurationMillis(status.duration) ||
              audioDurationMillisRef.current;
            audioDurationMillisRef.current = durationMillis;
            audioObservationRef.current = {
              sessionKey,
              positionSeconds: displayPositionMillis / 1000,
              durationSeconds: durationMillis / 1000,
              playbackRate: audioPlaybackRateRef.current,
            };
            // Only native playback can confirm progress. Optimistic play/seek
            // state and the paused status after loading a file are UI signals.
            if (
              podcastRequested &&
              (podcastEnded ||
                (status.playing &&
                  !status.isBuffering &&
                  !optimisticSeekActive))
            ) {
              onPodcastPlayback?.(audioObservationRef.current, podcastEnded);
            }
            const previousCommitted = committedAudioStatusRef.current;
            const commitDecision = getInlineExpoAudioStatusCommitDecision(
              previousCommitted,
              {
                positionMillis: displayPositionMillis,
                durationMillis,
                isPlaying: nextIsPlaying,
                isBuffering: nextIsBuffering,
              },
            );

            if (previousCommitted.isPlaying !== nextIsPlaying) {
              setIsAudioPlaying(nextIsPlaying);
            }
            if (previousCommitted.isBuffering !== nextIsBuffering) {
              setIsAudioBuffering(nextIsBuffering);
            }
            const committedDurationMillis =
              commitDecision.shouldCommitDurationMillis
                ? durationMillis
                : previousCommitted.durationMillis;
            if (commitDecision.shouldCommitPositionMillis) {
              setAudioClock({
                positionMillis: displayPositionMillis,
                durationMillis: committedDurationMillis,
              });
            }
            committedAudioStatusRef.current = {
              positionBucket: commitDecision.positionBucket,
              durationMillis: committedDurationMillis,
              isPlaying: nextIsPlaying,
              isBuffering: nextIsBuffering,
            };
          },
        );

        pendingSubscription = subscription;
        if (!isAdmitted()) return;

        let nativeDuration = 0;
        let safeInitialPosition = Math.max(
          0,
          Number.isFinite(initialPosition) ? initialPosition : 0,
        );
        if (resumeDuration) {
          if (sound.isLoaded) resumeDuration.observe(sound.duration);
          nativeDuration = (await resumeDuration.wait()) ?? 0;
          if (!isAdmitted()) return;
          safeInitialPosition = podcastResumeSeconds(
            { position_seconds: safeInitialPosition },
            nativeDuration || seed.savedPodcastDuration,
            "intensive",
          );
        }
        if (!failedBeforeInstall && safeInitialPosition > 0) {
          await sound.seekTo(safeInitialPosition);
        }
        if (!isAdmitted()) return;
        // The loaded event may have arrived during seekTo and been skipped
        // while the handle was pending. A paused player may not emit again.
        const isLoaded = !failedBeforeInstall && sound.isLoaded;
        const initialDurationMillis = isLoaded
          ? readAudioDurationMillis(sound.duration || nativeDuration)
          : 0;
        const initialPositionMillis = safeInitialPosition * 1000;
        audioPositionSecondsRef.current = safeInitialPosition;
        audioDurationMillisRef.current = initialDurationMillis;
        setAudioClock({
          positionMillis: initialPositionMillis,
          durationMillis: initialDurationMillis,
        });
        if (isLoaded) {
          audioObservationRef.current = {
            sessionKey,
            positionSeconds: safeInitialPosition,
            durationSeconds: initialDurationMillis / 1000,
          };
        }
        soundRef.current = sound;
        setAppliedRate(1);
        soundStatusSubscriptionRef.current = subscription;
        setSupportsRecentAudio(
          sourceType === "podcast" &&
            typeof sound.snapshotRecentAudio === "function",
        );
        const observe = () => {
          if (
            cancelled ||
            soundRef.current !== sound ||
            !lease?.isCurrent() ||
            !localIdentityCurrent()
          )
            return;
          invitationAudioRef.current?.dispose();
          invitationAudioRef.current = observeMobileActualAudio(
            () => readExpoActualPlaying(sound),
            () =>
              !cancelled &&
              soundRef.current === sound &&
              lease?.isCurrent() === true &&
              localIdentityCurrent(),
            sourceType,
          );
        };
        observeCurrentAudioRef.current = observe;
        observe();
        pendingSound = null;
        pendingSubscription = null;
        if (failedBeforeInstall) {
          commitAudioLoadFailure(nativeLoadFailure);
          return;
        }
        setIsAudioReady(isLoaded);
        if (isLoaded) {
          setAudioLoadFailed(false);
        }
        setIsAudioBuffering(!isLoaded);
        committedAudioStatusRef.current = {
          positionBucket: getInlineExpoAudioPositionBucket(
            initialPositionMillis,
          ),
          durationMillis: initialDurationMillis,
          isPlaying: false,
          isBuffering: !isLoaded,
        };
      } catch (error) {
        if (!isAdmitted()) return;
        commitAudioLoadFailure(error);
      } finally {
        // A canceled/failed initial seek never installs or leaks its handle.
        pendingSubscription?.remove();
        if (pendingSound) {
          try {
            await Promise.resolve(pendingSound.pause());
          } catch {
            // Still remove a native handle whose pause failed.
          }
          try {
            pendingSound.remove();
          } catch {
            // The native runtime may already have detached this handle.
          }
        }
      }
    };

    void setupAudio();

    return () => {
      invitationAudioRef.current?.dispose();
      invitationAudioRef.current = null;
      cancelled = true;
      resumeDuration?.cancel();
      claimPlaybackRef.current = null;
      ownershipLeaseRef.current?.release();
      ownershipLeaseRef.current = null;
      void stopOwnedPlayer(false);
    };
  }, [
    contentId,
    onPodcastPlayback,
    onResetReplay,
    playbackAvailable,
    podcastCacheScope,
    podcastPlaybackUrl,
    pauseAudio,
    sessionKey,
    reloadGeneration,
    sourceType,
    stopOwnedPlayer,
  ]);

  const snapshotRecentAudio = useCallback(
    async (seconds: 15 | 30): Promise<PodcastAlignmentWindow | null> => {
      const player = soundRef.current;
      if (!player || typeof player.snapshotRecentAudio !== "function")
        throw new Error("capture_unavailable");
      const captured = await player.snapshotRecentAudio(seconds);
      if (!captured || soundRef.current !== player) return null;
      return {
        pcmBase64: captured.pcmBase64,
        mediaStartSeconds: captured.mediaStartSeconds,
        mediaEndSeconds: captured.mediaEndSeconds,
        isSameSource: () => soundRef.current === player,
        isCurrent: () => {
          try {
            return (
              soundRef.current === player &&
              player.recentAudioEpoch === captured.epoch
            );
          } catch {
            return false;
          }
        },
      };
    },
    [],
  );

  const retryAudioLoad = useCallback(() => {
    setAudioLoadFailed(false);
    setIsAudioBuffering(true);
    setReloadGeneration((generation) => generation + 1);
  }, []);

  return {
    audioObservationRef,
    audioPositionSecondsRef,
    audioPlaybackRateRef,
    isAudioPlayingRef,
    isAudioReady,
    audioLoadFailed,
    isAudioPlaying,
    isAudioBuffering,
    audioPositionMillis,
    audioDurationMillis,
    currentAudioSeconds,
    totalAudioSeconds,
    playbackProgressPercent,
    hasAudioPlayer,
    readPlaybackPosition,
    syncTranscriptPosition,
    observeAudio,
    pauseAudio,
    resumeAudio,
    seekAudio,
    audioPlaybackRate,
    setAudioPlaybackRate,
    retryAudioLoad,
    canCaptureRecentAudio: isAudioReady && supportsRecentAudio,
    snapshotRecentAudio,
    toggleAudioPlay,
  };
}
