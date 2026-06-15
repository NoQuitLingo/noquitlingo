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
        sourceId: item?.sourceId ? String(item.sourceId) : undefined,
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
        lastMarkedAt: item?.lastMarkedAt ? String(item.lastMarkedAt) : undefined,
        autoReplayCountUsed: Number.isFinite(Number(item?.autoReplayCountUsed))
          ? Math.max(0, Math.floor(Number(item.autoReplayCountUsed)))
          : undefined,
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

export const parseStoredLookupItems = (raw: string | null): LookupItem[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        const kind: LookupItem["kind"] =
          item?.kind === "phrase" ? "phrase" : "word";
        return {
          key: String(item?.key || ""),
          kind,
          text: String(item?.text || "").trim(),
          sentence: String(item?.sentence || ""),
          sentenceIndex: Number.isFinite(Number(item?.sentenceIndex))
            ? Math.max(0, Math.floor(Number(item.sentenceIndex)))
            : 0,
          sourceId: String(item?.sourceId || ""),
          count: Number.isFinite(Number(item?.count))
            ? Math.max(1, Math.floor(Number(item.count)))
            : 1,
        };
      })
      .filter((item) => item.key && item.text && item.sourceId);
  } catch {
    return [];
  }
};
