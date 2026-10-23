export const BOOK_FINALE_HOLD_MS = 3000;

/** Readiness is a threshold, not a visual clamp. Safe inside a UI worklet. */
export function bookFoldForPull(distance: number) {
  "worklet";
  return 0.9 * (1 - Math.exp(-Math.max(0, distance) / 102));
}

export function bookCloseDuration(fold: number) {
  "worklet";
  return Math.max(180, 620 * (1 - Math.max(0, Math.min(1, fold))));
}
