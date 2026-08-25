import type { CurrentActivityLimits } from "./types";

export const MAX_READING_RECENT_LOOKUPS = 3;

export const DEFAULT_CURRENT_ACTIVITY_LIMITS: CurrentActivityLimits = {
  recentFacts: 30,
  recentItems: 12,
  companions: 6,
  dashboardContinueItems: 5,
  dashboardSourcePreviews: 8,
  readingSentences: 10,
  mediaSegments: 7,
  textFieldChars: 600,
  consumerTextChars: 4000,
  genericArrayItems: 50,
};

export const UNSAFE_CURRENT_ACTIVITY_KEY_PATTERN =
  /authorization|access[_-]?token|refresh[_-]?token|token|cookie|password|secret|provider[_-]?(?:error|message)|raw[_-]?html|raw[_-]?api|full[_-]?text|full[_-]?transcript|base64|binary|blob|image[_-]?data|ocr[_-]?raw/i;

export function mergeCurrentActivityLimits(
  limits: Partial<CurrentActivityLimits> = {},
): CurrentActivityLimits {
  return {
    ...DEFAULT_CURRENT_ACTIVITY_LIMITS,
    ...limits,
  };
}
