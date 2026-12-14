const PODCAST_SKIP_BACK_LISTENING_SECONDS = 15;
const PODCAST_SKIP_FORWARD_LISTENING_SECONDS = 30;
const DEFAULT_PLAYBACK_RATE = 1;
const CLIP_REVIEW_RATES = [1, 1.2, 1.4, 1.6, 0.6, 0.8] as const;
const SECONDS_PRECISION = 1000;

export const PODCAST_COMPLETION_REMAINING_SECONDS = 5;

export type ClipReviewRate = (typeof CLIP_REVIEW_RATES)[number];

export function getNextClipReviewSpeed(current: ClipReviewRate) {
  const index = CLIP_REVIEW_RATES.indexOf(current);
  const rate = CLIP_REVIEW_RATES[index + 1] ?? CLIP_REVIEW_RATES[0];
  return { rate, enteredSlowPlayback: current >= 1 && rate < 1 };
}

export type PodcastSkipSteps = Readonly<{
  backwardSeconds: number;
  forwardSeconds: number;
}>;

function roundSeconds(seconds: number): number {
  return Math.round(seconds * SECONDS_PRECISION) / SECONDS_PRECISION;
}

/**
 * Treats actively playing podcast audio as complete once no more than five
 * seconds remain. Callers still own the active-playback guard so paused seeks
 * and interrupted streams cannot infer completion from position alone.
 */
export function isPodcastPlaybackNearCompletion(
  positionSeconds: number,
  durationSeconds: number,
): boolean {
  if (
    !Number.isFinite(positionSeconds) ||
    positionSeconds < 0 ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return false;
  }

  return (
    durationSeconds - positionSeconds <= PODCAST_COMPLETION_REMAINING_SECONDS
  );
}

/**
 * Returns media-time seek steps that preserve the controls' listening-time span.
 * For example, at 0.5x the 15-second back control seeks 7.5 media seconds.
 */
export function getPodcastSkipStepsForPlaybackRate(
  playbackRate: number,
): PodcastSkipSteps {
  const safePlaybackRate =
    Number.isFinite(playbackRate) && playbackRate > 0
      ? playbackRate
      : DEFAULT_PLAYBACK_RATE;

  return {
    backwardSeconds: roundSeconds(
      PODCAST_SKIP_BACK_LISTENING_SECONDS * safePlaybackRate,
    ),
    forwardSeconds: roundSeconds(
      PODCAST_SKIP_FORWARD_LISTENING_SECONDS * safePlaybackRate,
    ),
  };
}

export function formatPodcastSkipSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) return "0";
  return String(roundSeconds(Math.max(0, seconds)));
}
