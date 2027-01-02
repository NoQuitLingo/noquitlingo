const PODCAST_RESUME_DURATION_TIMEOUT_MS = 4_000;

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
