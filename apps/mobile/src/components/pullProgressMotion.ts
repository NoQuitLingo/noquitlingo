/** Shared by chapter continuation and Home lookup: a deliberate pull fills
 * one circle, holds on commit, and resets promptly when cancelled. */
export const PULL_ACTIVATION_DISTANCE = 10;
export const PULL_TRIGGER_DISTANCE = 76;
export const PULL_RESET_DURATION = 160;
export const PULL_COMMIT_DURATION = 100;

export function getPullProgress(distance: number) {
  "worklet";
  return Math.max(
    0,
    Math.min(1, (distance - PULL_ACTIVATION_DISTANCE) / PULL_TRIGGER_DISTANCE),
  );
}
