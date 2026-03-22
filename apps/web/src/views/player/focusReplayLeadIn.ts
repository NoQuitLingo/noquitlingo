export const DEFAULT_FOCUS_CUE_DURATION_MS = 180;
export const DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS = 500;

export const getFocusReplayLeadInMs = (
  _cueDurationMs = DEFAULT_FOCUS_CUE_DURATION_MS,
  pauseAfterSeekMs = DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS,
): number => {
  const safePause = Number.isFinite(pauseAfterSeekMs)
    ? Math.max(0, Math.floor(pauseAfterSeekMs))
    : DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS;
  return safePause;
};
