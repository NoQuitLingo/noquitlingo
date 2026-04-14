export const TRANSCRIPT_LONG_PRESS_HINT_KEY =
  "podcast_transcript_long_press_hint_seen_v1";

export function shouldShowTranscriptLongPressHint(): boolean {
  if (typeof localStorage === "undefined") {
    return false;
  }

  return !localStorage.getItem(TRANSCRIPT_LONG_PRESS_HINT_KEY);
}

export function dismissTranscriptLongPressHint(): void {
  if (typeof localStorage === "undefined") {
    return;
  }

  localStorage.setItem(TRANSCRIPT_LONG_PRESS_HINT_KEY, "1");
}
