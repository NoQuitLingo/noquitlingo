import type { UnifiedSourceType } from "./unifiedPlayerTypes";

export function getMobilePlayerModeLabel(
  sourceType: UnifiedSourceType,
  focusListeningActive: boolean,
) {
  if (sourceType === "podcast") {
    return focusListeningActive ? "Focus Listening" : "Intensive Listening";
  }

  return "Audiobook";
}
