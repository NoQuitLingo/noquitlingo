export const CONTEXTUAL_LOOKUP_MIN_TURNS = 1;
export const CONTEXTUAL_LOOKUP_MAX_TURNS = 10;
export const DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS = 10;
export const MAX_CONTEXTUAL_LOOKUP_HISTORY_MESSAGES =
  (CONTEXTUAL_LOOKUP_MAX_TURNS - 1) * 2;

export function normalizeContextualLookupMaxTurns(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS;
  }
  return Math.min(
    CONTEXTUAL_LOOKUP_MAX_TURNS,
    Math.max(CONTEXTUAL_LOOKUP_MIN_TURNS, Math.floor(value)),
  );
}
