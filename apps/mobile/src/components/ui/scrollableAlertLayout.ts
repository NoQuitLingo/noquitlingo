export function getScrollableAlertMaxHeight(
  windowHeight: number,
  fontScale: number,
): number {
  // Leave more space for the fixed header and button on short windows or with
  // large accessibility text.
  const height = Math.max(windowHeight * 0.6, 300 * fontScale);
  return Math.round(Math.min(height, windowHeight - 32));
}
