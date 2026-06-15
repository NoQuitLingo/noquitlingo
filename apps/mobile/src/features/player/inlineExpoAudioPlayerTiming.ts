import { clamp } from "./unifiedPlayerUtils";

const UNKNOWN_AUDIO_DURATION_MILLIS = 1;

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
