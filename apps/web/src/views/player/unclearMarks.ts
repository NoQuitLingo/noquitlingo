export interface UnclearMarkItem {
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  markedAtTime?: number;
  startTime: number;
  endTime: number;
  markCount: number;
  lastMarkedAt: string;
  autoReplayCountUsed: number;
}

export const mergeUnclearMark = (
  prev: UnclearMarkItem[],
  next: UnclearMarkItem,
): UnclearMarkItem[] => {
  const idx = prev.findIndex((item) => item.key === next.key);
  if (idx < 0) {
    return [next, ...prev];
  }

  const existing = prev[idx];
  const merged: UnclearMarkItem = {
    ...existing,
    ...next,
    markCount: Math.max(1, existing.markCount || 1) + 1,
  };
  const remaining = prev.filter((_, index) => index !== idx);
  return [merged, ...remaining];
};

const toSafeNumber = (value: unknown): number => {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
};

export const sortUnclearMarks = (
  marks: UnclearMarkItem[],
): UnclearMarkItem[] => {
  return [...marks].sort((a, b) => {
    const timeA = toSafeNumber(a.startTime);
    const timeB = toSafeNumber(b.startTime);
    if (timeA !== timeB) {
      return timeB - timeA;
    }

    const endA = toSafeNumber(a.endTime);
    const endB = toSafeNumber(b.endTime);
    if (endA !== endB) {
      return endB - endA;
    }

    const idxA = toSafeNumber(a.sentenceIndex);
    const idxB = toSafeNumber(b.sentenceIndex);
    if (idxA !== idxB) {
      return idxB - idxA;
    }

    return b.key.localeCompare(a.key);
  });
};
