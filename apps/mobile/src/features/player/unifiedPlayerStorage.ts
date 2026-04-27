import type {
  BookmarkedSentence,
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
