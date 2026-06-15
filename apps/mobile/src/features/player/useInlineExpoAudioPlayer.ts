import { useCallback, useEffect, useRef, useState } from "react";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";

import { trackEvent } from "../../utils/analyticsTracker";
import type { UnifiedSourceType } from "./unifiedPlayerTypes";
import { clamp } from "./unifiedPlayerUtils";
import { getInlineExpoAudioSeekTargetMillis } from "./inlineExpoAudioPlayerTiming";

const OPTIMISTIC_AUDIO_STATE_MS = 900;

type UseInlineExpoAudioPlayerOptions = {
  sourceType: UnifiedSourceType | null;
  contentId?: string | null;
  playbackUrl: string | null;
  fallbackDurationSeconds?: number;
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
  onResetReplay,
}: UseInlineExpoAudioPlayerOptions) {
  const [isAudioReady, setIsAudioReady] = useState(false);
  const [audioLoadFailed, setAudioLoadFailed] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isAudioBuffering, setIsAudioBuffering] = useState(false);
  const [audioPositionMillis, setAudioPositionMillis] = useState(0);
  const [audioDurationMillis, setAudioDurationMillis] = useState(1);

  const soundRef = useRef<AudioPlayer | null>(null);
  const soundStatusSubscriptionRef = useRef<{ remove: () => void } | null>(
    null,
  );
  const audioPositionSecondsRef = useRef(0);
  const audioDurationMillisRef = useRef(1);
  const fallbackDurationMillisRef = useRef(1);
  const isAudioPlayingRef = useRef(false);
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
    audioPositionSecondsRef.current = currentAudioSeconds;
  }, [currentAudioSeconds]);

  useEffect(() => {
    audioDurationMillisRef.current = audioDurationMillis;
  }, [audioDurationMillis]);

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

  const pauseAudio = useCallback(async () => {
    if (!soundRef.current) return false;
    const previousPlaying = isAudioPlayingRef.current;
    setIsAudioPlaying(false);
    isAudioPlayingRef.current = false;
    setIsAudioBuffering(false);
    optimisticPlaybackRef.current = {
      isPlaying: false,
      until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
    };
    try {
      await Promise.resolve(soundRef.current.pause());
      return true;
    } catch (pauseError) {
      optimisticPlaybackRef.current = null;
      setIsAudioPlaying(previousPlaying);
      isAudioPlayingRef.current = previousPlaying;
      console.warn("[UnifiedPlayer] Failed to pause audio:", pauseError);
      return false;
    }
  }, []);

  const resumeAudio = useCallback(async () => {
    if (!soundRef.current) return false;
    const previousPlaying = isAudioPlayingRef.current;
    setIsAudioPlaying(true);
    isAudioPlayingRef.current = true;
    setIsAudioBuffering(false);
    optimisticPlaybackRef.current = {
      isPlaying: true,
      until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
    };
    try {
      await Promise.resolve(soundRef.current.play());
      return true;
    } catch (playError) {
      optimisticPlaybackRef.current = null;
      setIsAudioPlaying(previousPlaying);
      isAudioPlayingRef.current = previousPlaying;
      console.warn("[UnifiedPlayer] Failed to play audio:", playError);
      return false;
    }
  }, []);

  const seekAudio = useCallback(
    async (seconds: number, reason: "manual" | "replay" = "manual") => {
      if (!soundRef.current) return;
      const nextMillis = getInlineExpoAudioSeekTargetMillis({
        targetSeconds: seconds,
        audioDurationMillis: audioDurationMillisRef.current,
        fallbackDurationMillis: fallbackDurationMillisRef.current,
      });
      setAudioPositionMillis(nextMillis);
      audioPositionSecondsRef.current = nextMillis / 1000;
      setIsAudioBuffering(false);
      optimisticSeekRef.current = {
        positionMillis: nextMillis,
        until: Date.now() + OPTIMISTIC_AUDIO_STATE_MS,
      };

      try {
        await soundRef.current.seekTo(nextMillis / 1000);
      } catch (seekError) {
        optimisticSeekRef.current = null;
        console.warn("[UnifiedPlayer] Failed to seek audio:", seekError);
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
    },
    [contentId, onResetReplay, sourceType],
  );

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

      if (soundRef.current) {
        soundStatusSubscriptionRef.current?.remove();
        soundStatusSubscriptionRef.current = null;
        try {
          await Promise.resolve(soundRef.current.pause());
          soundRef.current.remove();
        } catch {
          // Ignore teardown races from already-removed players.
        }
        soundRef.current = null;
      }

      setIsAudioReady(false);
      setAudioLoadFailed(false);
      setIsAudioBuffering(true);
      setAudioPositionMillis(0);
      setAudioDurationMillis(1);
      audioDurationMillisRef.current = 1;
      setIsAudioPlaying(false);
      optimisticPlaybackRef.current = null;
      optimisticSeekRef.current = null;

      try {
        const sound = createAudioPlayer(
          { uri: playbackUrl },
          { updateInterval: 200 },
        );
        const subscription = sound.addListener(
          "playbackStatusUpdate",
          (status: AudioStatus) => {
            if (cancelled) return;
            if (!status.isLoaded) {
              if (isUnloadedFailureStatus(status)) {
                setIsAudioReady(false);
                setAudioLoadFailed(true);
                setIsAudioBuffering(false);
              }
              return;
            }
            setIsAudioReady(true);
            const now = Date.now();
            const playbackOverride = optimisticPlaybackRef.current;
            if (playbackOverride) {
              if (
                playbackOverride.isPlaying === status.playing ||
                now > playbackOverride.until
              ) {
                optimisticPlaybackRef.current = null;
                setIsAudioPlaying(status.playing);
                isAudioPlayingRef.current = status.playing;
              } else {
                setIsAudioPlaying(playbackOverride.isPlaying);
                isAudioPlayingRef.current = playbackOverride.isPlaying;
              }
            } else {
              setIsAudioPlaying(status.playing);
              isAudioPlayingRef.current = status.playing;
            }
            const keepOptimisticControlState =
              Boolean(playbackOverride && now <= playbackOverride.until) ||
              Boolean(
                optimisticSeekRef.current &&
                  now <= optimisticSeekRef.current.until,
              );
            setIsAudioBuffering(
              keepOptimisticControlState ? false : status.isBuffering,
            );
            const seekOverride = optimisticSeekRef.current;
            const positionMillis = status.currentTime * 1000;
            if (seekOverride) {
              const reachedSeekTarget =
                Math.abs(positionMillis - seekOverride.positionMillis) < 450;
              if (reachedSeekTarget || now > seekOverride.until) {
                optimisticSeekRef.current = null;
                setAudioPositionMillis(positionMillis);
                audioPositionSecondsRef.current = status.currentTime;
              } else {
                setAudioPositionMillis(seekOverride.positionMillis);
                audioPositionSecondsRef.current =
                  seekOverride.positionMillis / 1000;
              }
            } else {
              setAudioPositionMillis(positionMillis);
              audioPositionSecondsRef.current = status.currentTime;
            }
            const durationMillis = status.duration * 1000 || 1;
            audioDurationMillisRef.current = durationMillis;
            setAudioDurationMillis(durationMillis);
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

        soundRef.current = sound;
        soundStatusSubscriptionRef.current = subscription;
        setIsAudioReady(sound.isLoaded);
        setIsAudioBuffering(!sound.isLoaded);
      } catch {
        if (cancelled) return;
        setIsAudioReady(false);
        setAudioLoadFailed(true);
        setIsAudioBuffering(false);
      }
    };

    void setupAudio();

    return () => {
      cancelled = true;
      const sound = soundRef.current;
      soundRef.current = null;
      soundStatusSubscriptionRef.current?.remove();
      soundStatusSubscriptionRef.current = null;
      if (sound) {
        try {
          void Promise.resolve(sound.pause()).catch(() => undefined);
          sound.remove();
        } catch {
          // Ignore teardown races from already-removed players.
        }
      }
    };
  }, [contentId, onResetReplay, playbackUrl, sourceType]);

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
    toggleAudioPlay,
  };
}
