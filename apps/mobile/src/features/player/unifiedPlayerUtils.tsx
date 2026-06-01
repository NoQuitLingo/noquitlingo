import { Text } from "react-native";

import { getApiBaseUrl } from "../../lib/platform-init";
export {
  parseSegmentIndexFromId,
  parseStoredBookmarks,
  parseStoredStudyBasket,
  parseStoredUnclearMarks,
  STORAGE_PREFIX,
} from "./unifiedPlayerStorage";

export const DEFAULT_UNCLEAR_REWIND_SECONDS = 2;
export const DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS = 4;
export const PODCAST_SESSION_HEARTBEAT_MS = 5000;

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

export const renderHighlightedText = (text: string, highlights: Set<string>) => {
  if (!text.trim() || highlights.size === 0) {
    return text;
  }

  return text.split(/(\s+)/).map((part, index) => {
    const normalized = normalizeWordToken(part);
    if (!normalized || !highlights.has(normalized)) {
      return part;
    }

    return (
      <Text
        key={`${normalized}-${index}`}
        className="bg-action-primary-bg/10 text-text-primary"
      >
        {part}
      </Text>
    );
  });
};

export const normalizeAudioUrl = (audioUrl?: string | null): string | null => {
  if (!audioUrl) return null;
  if (audioUrl.startsWith("http://") || audioUrl.startsWith("https://")) {
    return audioUrl;
  }
  return `${getApiBaseUrl()}${audioUrl}`;
};
