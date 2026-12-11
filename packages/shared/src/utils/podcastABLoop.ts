export const MIN_PODCAST_AB_LOOP_SECONDS = 0.25;

/** Use the same minimum span as Podcast Clip Review. */
export function getPodcastABLoopPointProblem({
  start,
  position,
  duration,
}: {
  start: number | null;
  position: number;
  duration: number;
}): "tooLateForA" | "tooEarlyForB" | null {
  if (start === null) {
    return position > duration - MIN_PODCAST_AB_LOOP_SECONDS
      ? "tooLateForA"
      : null;
  }
  return position < start + MIN_PODCAST_AB_LOOP_SECONDS ? "tooEarlyForB" : null;
}
