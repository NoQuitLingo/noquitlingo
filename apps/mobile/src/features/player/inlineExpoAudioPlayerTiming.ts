import { clamp } from "./unifiedPlayerUtils";

const UNKNOWN_AUDIO_DURATION_MILLIS = 1;
export const INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS = 250;
const AUDIO_POSITION_STATE_BUCKET_MILLIS = INLINE_EXPO_AUDIO_UPDATE_INTERVAL_MS;
const AUDIO_DURATION_MATERIAL_CHANGE_MILLIS = 250;

export type InlineExpoAudioStatusCommitSnapshot = {
  positionBucket: number;
  durationMillis: number;
  isPlaying: boolean;
  isBuffering: boolean;
};

type InlineExpoAudioStatusCommitInput = {
  positionMillis: number;
  durationMillis: number;
  isPlaying: boolean;
  isBuffering: boolean;
};

type InlineExpoAudioEffectivePositionInput = {
  nativePositionMillis: number;
  optimisticSeekPositionMillis?: number | null;
  optimisticSeekActive: boolean;
};

export function getInlineExpoAudioSeekTargetMillis({
  targetSeconds,
  audioDurationMillis,
  fallbackDurationMillis,
}: {
  targetSeconds: number;
  audioDurationMillis: number;
  fallbackDurationMillis?: number;
}) {
  const usableDurationMillis =
    audioDurationMillis > UNKNOWN_AUDIO_DURATION_MILLIS
      ? audioDurationMillis
      : Math.max(fallbackDurationMillis || 0, UNKNOWN_AUDIO_DURATION_MILLIS);
  return clamp(targetSeconds * 1000, 0, usableDurationMillis);
}

export function getInlineExpoAudioPositionBucket(positionMillis: number) {
  return Math.floor(positionMillis / AUDIO_POSITION_STATE_BUCKET_MILLIS);
}

export function getInlineExpoAudioStatusCommitDecision(
  previous: InlineExpoAudioStatusCommitSnapshot,
  next: InlineExpoAudioStatusCommitInput,
) {
  const positionBucket = getInlineExpoAudioPositionBucket(next.positionMillis);
  const hadDuration = previous.durationMillis > 0;
  const hasDuration = next.durationMillis > 0;
  const durationChangedMaterially =
    hasDuration !== hadDuration ||
    Math.abs(next.durationMillis - previous.durationMillis) >=
      AUDIO_DURATION_MATERIAL_CHANGE_MILLIS;
  const playStateChanged = next.isPlaying !== previous.isPlaying;
  const bufferStateChanged = next.isBuffering !== previous.isBuffering;
  const positionBucketChanged = positionBucket !== previous.positionBucket;

  return {
    positionBucket,
    shouldCommitDurationMillis: durationChangedMaterially,
    shouldCommitPositionMillis:
      positionBucketChanged ||
      durationChangedMaterially ||
      playStateChanged ||
      bufferStateChanged,
  };
}

export function getInlineExpoAudioEffectivePositionMillis({
  nativePositionMillis,
  optimisticSeekPositionMillis,
  optimisticSeekActive,
}: InlineExpoAudioEffectivePositionInput) {
  if (
    optimisticSeekActive &&
    optimisticSeekPositionMillis !== null &&
    optimisticSeekPositionMillis !== undefined
  ) {
    return optimisticSeekPositionMillis;
  }

  return nativePositionMillis;
}
