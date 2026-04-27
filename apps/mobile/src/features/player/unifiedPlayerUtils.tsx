import { Text } from "react-native";

import { getApiBaseUrl } from "../../lib/platform-init";
import {
  type BookmarkedSentence,
  type StudyBasketItem,
  type UnclearMark,
} from "./unifiedPlayerTypes";

export const STORAGE_PREFIX = "mobile:unified-player";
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
        className="bg-accent-primary/10 text-text-primary"
      >
        {part}
      </Text>
    );
  });
};

export const parseSegmentIndexFromId = (id: string) => {
  const parts = id.split("-");
  const index = Number(parts[parts.length - 1]);
  return Number.isFinite(index) ? Math.max(0, Math.floor(index)) : -1;
};

export const normalizeAudioUrl = (audioUrl?: string | null): string | null => {
  if (!audioUrl) return null;
  if (audioUrl.startsWith("http://") || audioUrl.startsWith("https://")) {
    return audioUrl;
  }
  return `${getApiBaseUrl()}${audioUrl}`;
};

export const parseStoredUnclearMarks = (raw: string | null): UnclearMark[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => ({
        id: String(item?.id || ""),
        text: String(item?.text || "").trim(),
        markTime: Number(item?.markTime || 0),
      }))
      .filter((item) => item.id && item.text && Number.isFinite(item.markTime));
  } catch {
    return [];
  }
};

export const parseStoredStudyBasket = (raw: string | null): StudyBasketItem[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    if (parsed.every((item) => typeof item === "string")) {
      return (parsed as string[])
        .map((text, index) => ({
          id: `legacy-${index}-${text.slice(0, 10)}`,
          text: text.trim(),
          startTime: 0,
          endTime: 0,
          segmentIndex: -1,
        }))
        .filter((item) => item.text.length > 0);
    }

    return parsed
      .map((item) => ({
        id: String(item?.id || ""),
        text: String(item?.text || "").trim(),
        startTime: Number(item?.startTime || 0),
        endTime: Number(item?.endTime || 0),
        segmentIndex:
          typeof item?.segmentIndex === "number"
            ? item.segmentIndex
            : parseSegmentIndexFromId(String(item?.id || "")),
      }))
      .filter((item) => item.id && item.text);
  } catch {
    return [];
  }
};

export const parseStoredBookmarks = (
  raw: string | null,
): BookmarkedSentence[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => ({
        id: String(item?.id || ""),
        text: String(item?.text || "").trim(),
        startTime: Number(item?.startTime || 0),
        endTime: Number(item?.endTime || 0),
        segmentIndex:
          typeof item?.segmentIndex === "number"
            ? item.segmentIndex
            : parseSegmentIndexFromId(String(item?.id || "")),
      }))
      .filter((item) => item.id && item.text);
  } catch {
    return [];
  }
};
