import { restoreStudyBasketLookup } from "@noquitlingo/shared";
import type {
  BookmarkedSentence,
  LookupItem,
  StudyBasketItem,
  UnclearMark,
} from "./unifiedPlayerTypes";

export const STORAGE_PREFIX = "mobile:unified-player";

export const parseSegmentIndexFromId = (id: string) => {
  const parts = id.split("-");
  const index = Number(parts[parts.length - 1]);
  return Number.isFinite(index) ? Math.max(0, Math.floor(index)) : -1;
};

function storedLocator(item: Partial<StudyBasketItem> | null) {
  return {
    basketKey: typeof item?.basketKey === "string" ? item.basketKey : undefined,
    sourceId: typeof item?.sourceId === "string" ? item.sourceId : undefined,
    mediaRevision:
      item?.mediaRevision === null || typeof item?.mediaRevision === "string"
        ? item.mediaRevision
        : undefined,
    transcriptRevision:
      item?.transcriptRevision === null ||
      typeof item?.transcriptRevision === "string"
        ? item.transcriptRevision
        : undefined,
  };
}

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
        sentenceIndex: Number.isFinite(Number(item?.sentenceIndex))
          ? Math.max(0, Math.floor(Number(item.sentenceIndex)))
          : undefined,
        ...storedLocator(item),
        startTime: Number.isFinite(Number(item?.startTime))
          ? Math.max(0, Number(item.startTime))
          : undefined,
        endTime: Number.isFinite(Number(item?.endTime))
          ? Math.max(0, Number(item.endTime))
          : undefined,
        markCount: Number.isFinite(Number(item?.markCount))
          ? Math.max(1, Math.floor(Number(item.markCount)))
          : undefined,
        jumpCount: Number.isFinite(Number(item?.jumpCount))
          ? Math.max(0, Math.floor(Number(item.jumpCount)))
          : undefined,
        lastMarkedAt: item?.lastMarkedAt
          ? String(item.lastMarkedAt)
          : undefined,
        autoReplayCountUsed: Number.isFinite(Number(item?.autoReplayCountUsed))
          ? Math.max(0, Math.floor(Number(item.autoReplayCountUsed)))
          : undefined,
      }))
      .filter((item) => item.id && item.text && Number.isFinite(item.markTime));
  } catch {
    return [];
  }
};

export const parseStoredStudyBasket = (
  raw: string | null,
): StudyBasketItem[] => {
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
        ...storedLocator(item),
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
        ...storedLocator(item),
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

export const parseStoredLookupItems = (raw: string | null): LookupItem[] => {
  if (raw === null) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed))
    throw new Error("Invalid Study Basket collection");
  const keys = new Set<string>();
  return parsed.map((item) => {
    const identity = restoreStudyBasketLookup(item);
    if (!item.sourceId || keys.has(identity.key))
      throw new Error("Invalid Study Basket reference");
    keys.add(identity.key);
    return {
      ...item,
      ...identity,
      sentence: String(item.sentence || ""),
      sentenceIndex: Math.max(0, Math.floor(Number(item.sentenceIndex) || 0)),
      count: Math.max(1, Math.floor(Number(item.count) || 1)),
    };
  });
};
