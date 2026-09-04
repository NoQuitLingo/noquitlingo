import type { UnifiedSourceType } from "./unifiedPlayerTypes";

export function getMobilePlayerModeLabel(sourceType: UnifiedSourceType) {
  return sourceType === "podcast" ? "Intensive Listening" : "Audiobook";
}
