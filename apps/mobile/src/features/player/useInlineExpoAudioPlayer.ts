import { useCallback, useEffect, useRef, useState } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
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
let nextInlineAudioOwnerId = 0;

type UseInlineExpoAudioPlayerOptions = {
  sourceType: UnifiedSourceType | null;
  contentId?: string | null;
  playbackUrl: string | null;
  fallbackDurationSeconds?: number;
  initialPositionSeconds?: number;
  onResetReplay: () => void;
};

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
  fallbackDurationSeconds,
  initialPositionSeconds = 0,
  onResetReplay,
}: UseInlineExpoAudioPlayerOptions) {
  const [isAudioReady, setIsAudioReady] = useState(false);
  const [audioLoadFailed, setAudioLoadFailed] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isAudioBuffering, setIsAudioBuffering] = useState(false);
  const [audioPositionMillis, setAudioPositionMillis] = useState(0);
  const [audioDurationMillis, setAudioDurationMillis] = useState(1);
  const [reloadGeneration, setReloadGeneration] = useState(0);

  const soundRef = useRef<AudioPlayer | null>(null);
  const ownershipLeaseRef = useRef<MobileAudioOwnershipLease | null>(null);
  const ownershipIdRef = useRef(`unified-inline:${++nextInlineAudioOwnerId}`);
  const soundStatusSubscriptionRef = useRef<{ remove: () => void } | null>(
    null,
  );
  const audioPositionSecondsRef = useRef(0);
  const audioDurationMillisRef = useRef(1);
  const fallbackDurationMillisRef = useRef(1);
  const isAudioPlayingRef = useRef(false);
  const audioFailureReportedRef = useRef(false);
  const committedAudioStatusRef = useRef<InlineExpoAudioStatusCommitSnapshot>({
    positionBucket: 0,
    durationMillis: 1,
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

  const setAudioPlaybackRate = useCallback((rate: number) => {
    const player = soundRef.current;
    if (!player) return false;

    const safeRate = clamp(Number.isFinite(rate) ? rate : 1, 0.25, 2);
    try {
      player.shouldCorrectPitch = true;
      player.setPlaybackRate(safeRate);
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

  const resumeAudio = useCallback(async () => {
    if (!soundRef.current) return false;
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
      await Promise.resolve(soundRef.current.play());
      return true;
    } catch (error) {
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
  }, []);

  const seekAudio = useCallback(
    async (seconds: number, reason: "manual" | "replay" = "manual") => {
      if (!soundRef.current) return false;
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
      setAudioPositionMillis(nextMillis);
      audioPositionSecondsRef.current = nextMillis / 1000;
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
        await soundRef.current.seekTo(nextMillis / 1000);
      } catch (error) {
        reportMobileActionFailure(error, {
          operation:
            reason === "manual" ? "player.audio.seek" : "player.audio.replay",
          severity: reason === "manual" ? "error" : "warning",
        });
        optimisticSeekRef.current = null;
        setAudioPositionMillis(previousPositionMillis);
        audioPositionSecondsRef.current = previousPositionMillis / 1000;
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
    const sound = soundRef.current;
    soundRef.current = null;
    soundStatusSubscriptionRef.current?.remove();
    soundStatusSubscriptionRef.current = null;
    if (sound) {
      try {
        await Promise.resolve(sound.pause());
        sound.remove();
      } catch {
        // Ignore teardown races from already-removed players.
      }
    }
    setIsAudioPlaying(false);
    isAudioPlayingRef.current = false;
    setIsAudioBuffering(false);
    setIsAudioReady(false);
    if (revoked) setAudioLoadFailed(true);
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

    await resumeAudio();
    trackEvent({
      event_name: "unified_player_play",
      module: "player",
      action: "play",
      source_type: sourceType,
      content_id: contentId,
      position_seconds: currentAudioSeconds,
    });
  }, [
    contentId,
    currentAudioSeconds,
    isAudioPlaying,
    pauseAudio,
    resumeAudio,
    sourceType,
  ]);

  useEffect(() => {
    let cancelled = false;

    const setupAudio = async () => {
      if (!sourceType || !contentId || !playbackUrl) {
        setIsAudioReady(false);
        setIsAudioBuffering(false);
        onResetReplay();
        return;
      }

      const lease = await mobileAudioOwnership.claim({
        kind: "unified-intensive",
        ownerId: ownershipIdRef.current,
        stop: () => stopOwnedPlayer(true),
      });
      if (cancelled || !lease.isCurrent()) {
        lease.release();
        return;
      }
      ownershipLeaseRef.current = lease;
      await stopOwnedPlayer(false);
      if (cancelled || !lease.isCurrent()) return;

      setIsAudioReady(false);
      setAudioLoadFailed(false);
      audioFailureReportedRef.current = false;
      setIsAudioBuffering(true);
      setAudioPositionMillis(0);
      audioPositionSecondsRef.current = 0;
      setAudioDurationMillis(1);
      audioDurationMillisRef.current = 1;
      setIsAudioPlaying(false);
      isAudioPlayingRef.current = false;
      committedAudioStatusRef.current = {
        positionBucket: 0,
        durationMillis: 1,
        isPlaying: false,
        isBuffering: true,
      };
      optimisticPlaybackRef.current = null;
      optimisticSeekRef.current = null;

      try {
        const sound = createAudioPlayer(
          { uri: playbackUrl },
          { updateInterval: INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS },
        );
        const subscription = sound.addListener(
          "playbackStatusUpdate",
          (status: AudioStatus) => {
            if (cancelled) return;
            if (!status.isLoaded) {
              if (isUnloadedFailureStatus(status)) {
                if (!audioFailureReportedRef.current) {
                  audioFailureReportedRef.current = true;
                  reportMobileActionFailure(
                    { code: "native_audio_load_failed" },
                    { operation: "player.audio.load" },
                  );
                }
                setIsAudioReady(false);
                setAudioLoadFailed(true);
                setIsAudioBuffering(false);
                committedAudioStatusRef.current = {
                  ...committedAudioStatusRef.current,
                  isBuffering: false,
                };
              }
              return;
            }
            setIsAudioReady(true);
            setAudioLoadFailed(false);
            audioFailureReportedRef.current = false;
            const now = Date.now();
            const playbackOverride = optimisticPlaybackRef.current;
            let nextIsPlaying = status.playing;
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
                450;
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
            const durationMillis = status.duration * 1000 || 1;
            audioDurationMillisRef.current = durationMillis;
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
            if (commitDecision.shouldCommitPositionMillis) {
              setAudioPositionMillis(displayPositionMillis);
            }
            if (commitDecision.shouldCommitDurationMillis) {
              setAudioDurationMillis(durationMillis);
            }
            committedAudioStatusRef.current = {
              positionBucket: commitDecision.positionBucket,
              durationMillis: commitDecision.shouldCommitDurationMillis
                ? durationMillis
                : previousCommitted.durationMillis,
              isPlaying: nextIsPlaying,
              isBuffering: nextIsBuffering,
            };
          },
        );

        if (cancelled) {
          subscription.remove();
          try {
            await Promise.resolve(sound.pause());
            sound.remove();
          } catch {
            // Ignore teardown races from already-removed players.
          }
          return;
        }

        const safeInitialPosition = Math.max(
          0,
          Number.isFinite(initialPositionSeconds) ? initialPositionSeconds : 0,
        );
        if (safeInitialPosition > 0) {
          await sound.seekTo(safeInitialPosition);
          const initialMillis = safeInitialPosition * 1000;
          audioPositionSecondsRef.current = safeInitialPosition;
          setAudioPositionMillis(initialMillis);
          committedAudioStatusRef.current = {
            ...committedAudioStatusRef.current,
            positionBucket: getInlineExpoAudioPositionBucket(initialMillis),
          };
        }
        soundRef.current = sound;
        soundStatusSubscriptionRef.current = subscription;
        setIsAudioReady(sound.isLoaded);
        if (sound.isLoaded) {
          setAudioLoadFailed(false);
        }
        setIsAudioBuffering(!sound.isLoaded);
        committedAudioStatusRef.current = {
          ...committedAudioStatusRef.current,
          isBuffering: !sound.isLoaded,
        };
      } catch (error) {
        if (cancelled) return;
        audioFailureReportedRef.current = true;
        reportMobileActionFailure(error, {
          operation: "player.audio.load",
        });
        setIsAudioReady(false);
        setAudioLoadFailed(true);
        setIsAudioBuffering(false);
        committedAudioStatusRef.current = {
          ...committedAudioStatusRef.current,
          isBuffering: false,
        };
      }
    };

    void setupAudio();

    return () => {
      cancelled = true;
      ownershipLeaseRef.current?.release();
      ownershipLeaseRef.current = null;
      void stopOwnedPlayer(false);
    };
  }, [
    contentId,
    initialPositionSeconds,
    onResetReplay,
    playbackUrl,
    reloadGeneration,
    sourceType,
    stopOwnedPlayer,
  ]);

  const retryAudioLoad = useCallback(() => {
    setAudioLoadFailed(false);
    setIsAudioBuffering(true);
    setReloadGeneration((generation) => generation + 1);
  }, []);

  return {
    audioPositionSecondsRef,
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
    pauseAudio,
    resumeAudio,
    seekAudio,
    setAudioPlaybackRate,
    retryAudioLoad,
    toggleAudioPlay,
  };
}
