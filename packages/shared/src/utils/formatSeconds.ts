/**
 * Format seconds into an adaptive human-readable duration string.
 *
 * Formatting rules:
 * - 0 seconds: "0m"
 * - 1-59 seconds: "{seconds}s" (e.g., "30s")
 * - 60-3599 seconds: "{minutes}m" (e.g., "2m")
 * - >=3600 seconds: "{hours}h {minutes}m" (e.g., "1h 30m", "50h 0m")
 *
 * Input is rounded to the nearest integer and clamped to >= 0.
 * Shared across web and mobile.
 */
export function formatSeconds(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds)
    ? Math.max(0, Math.round(seconds))
    : 0;
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remainingSeconds = safeSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes === 0 && remainingSeconds > 0) {
    return `${remainingSeconds}s`;
  }
  return `${minutes}m`;
}
