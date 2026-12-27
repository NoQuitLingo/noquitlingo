import { Text, type TextStyle } from "react-native";

import { getApiBaseUrl } from "../../lib/platform-init";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
export {
  parseSegmentIndexFromId,
  parseStoredBookmarks,
  parseStoredStudyBasket,
  parseStoredUnclearMarks,
  STORAGE_PREFIX,
} from "./unifiedPlayerStorage";

export const DEFAULT_UNCLEAR_REWIND_SECONDS = 2;
export const DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS = 4;
export { PODCAST_SESSION_HEARTBEAT_MS } from "@noquitlingo/shared";

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export const formatSeconds = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const totalSeconds = Math.floor(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
};

const normalizeWordToken = (token: string) =>
  token.toLowerCase().replace(/^[^a-zA-Z']+|[^a-zA-Z']+$/g, "");

const highlightedTextStyles = createThemedStyles(({ colors }) => ({
  word: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
    color: colors.text.primary,
  },
}));

export const renderHighlightedText = (
  text: string,
  highlights: Set<string>,
  highlightedStyle: TextStyle,
) => {
  if (!text.trim() || highlights.size === 0) {
    return text;
  }

  return text.split(/(\s+)/).map((part, index) => {
    const normalized = normalizeWordToken(part);
    if (!normalized || !highlights.has(normalized)) {
      return part;
    }

    return (
      <Text key={`${normalized}-${index}`} style={highlightedStyle}>
        {part}
      </Text>
    );
  });
};

export function HighlightedText({
  text,
  highlights,
}: {
  text: string;
  highlights: Set<string>;
}) {
  const styles = useThemedStyles(highlightedTextStyles);
  return renderHighlightedText(text, highlights, styles.word);
}

export const normalizeAudioUrl = (audioUrl?: string | null): string | null => {
  if (!audioUrl) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(audioUrl)) {
    return audioUrl;
  }
  return `${getApiBaseUrl()}${audioUrl}`;
};
