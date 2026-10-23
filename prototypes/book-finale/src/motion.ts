// Fixture-only motion contract, shared by the native and browser demos.
export const PULL_THRESHOLD = 96;
export const PULL_DEAD_ZONE = 8;
export const PALETTE = {
  backdrop: "#e8e3d9",
  paper: "#fffaf0",
  ink: "#322e2a",
  muted: "#81796f",
  cover: "#873d3c",
  coverInk: "#fff2d2",
  spine: "#632a2a",
  line: "#dfd5c5",
  confetti: ["#dca44b", "#b85b56", "#608b83", "#8b80aa", "#e8cfa1"],
};
export const BOOK_TITLE = "The Art of\nSmall Steps";
export const BOOK_COPY =
  "And somewhere between the first page and the last,\nsomething had changed.\n\nNot all at once.\nNot with a grand announcement.\n\nJust one small step, then another.\n\nThe end.";

export function foldForPull(distance: number): number {
  "worklet";
  // Readiness is a threshold; visual progress is not capped at that threshold.
  return 0.9 * (1 - Math.exp(-Math.max(0, distance) / 102));
}
export function closeDuration(fold: number): number {
  "worklet";
  return Math.max(180, 440 * (1 - Math.min(1, Math.max(0, fold))));
}
