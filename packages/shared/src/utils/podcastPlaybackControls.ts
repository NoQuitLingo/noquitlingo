const PODCAST_SKIP_BACK_LISTENING_SECONDS = 15;
const PODCAST_SKIP_FORWARD_LISTENING_SECONDS = 30;
const DEFAULT_PLAYBACK_RATE = 1;
const SECONDS_PRECISION = 1000;

export type PodcastSkipSteps = Readonly<{
  backwardSeconds: number;
  forwardSeconds: number;
}>;

function roundSeconds(seconds: number): number {
  return Math.round(seconds * SECONDS_PRECISION) / SECONDS_PRECISION;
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
