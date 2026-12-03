const PODCAST_RESUME_DURATION_TIMEOUT_MS = 4_000;
const PODCAST_RESUME_END_TOLERANCE_SECONDS = 1;

export function isPodcastResumePositionAtEnd(
  positionSeconds: number,
  durationSeconds: number,
): boolean {
  return (
    Number.isFinite(positionSeconds) &&
    positionSeconds > 0 &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0 &&
    positionSeconds >= durationSeconds - PODCAST_RESUME_END_TOLERANCE_SECONDS
  );
}

export function resolvePodcastResumePosition(
  positionSeconds: number,
  durationSeconds: number,
): number {
  return !Number.isFinite(positionSeconds) ||
    positionSeconds <= 0 ||
    isPodcastResumePositionAtEnd(positionSeconds, durationSeconds)
    ? 0
    : positionSeconds;
}

// The player's existing status subscription supplies the duration. A decoder
// that cannot report a finite duration keeps the caller's metadata fallback.
export function createPodcastResumeDurationProbe() {
  let settle!: (duration: number | null) => void;
  const duration = new Promise<number | null>((resolve) => {
    settle = resolve;
  });
  return {
    observe(seconds: number) {
      if (Number.isFinite(seconds) && seconds > 0) settle(seconds);
    },
    cancel: () => settle(null),
    async wait() {
      const timeout = setTimeout(
        () => settle(0),
        PODCAST_RESUME_DURATION_TIMEOUT_MS,
      );
      try {
        return await duration;
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
