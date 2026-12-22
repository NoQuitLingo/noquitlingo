import { PLAYBACK_RATES } from "@noquitlingo/shared";

export type PlaybackRateDirection = "decrease" | "increase";

export function getAdjacentPlayerPlaybackRate(
  playbackRate: number,
  direction: PlaybackRateDirection,
): number {
  const safePlaybackRate = Number.isFinite(playbackRate) ? playbackRate : 1;
  const epsilon = 0.000_001;

  if (direction === "decrease") {
    for (let index = PLAYBACK_RATES.length - 1; index >= 0; index -= 1) {
      if (PLAYBACK_RATES[index] < safePlaybackRate - epsilon) {
        return PLAYBACK_RATES[index];
      }
    }
    return PLAYBACK_RATES[0];
  }

  for (const rate of PLAYBACK_RATES) {
    if (rate > safePlaybackRate + epsilon) {
      return rate;
    }
  }
  return PLAYBACK_RATES[PLAYBACK_RATES.length - 1];
}
