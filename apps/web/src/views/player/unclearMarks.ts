export interface UnclearMarkItem {
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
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

const parseTime = (iso: string): number => {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
};

export const sortUnclearMarks = (
  marks: UnclearMarkItem[],
): UnclearMarkItem[] => {
  return [...marks].sort((a, b) => {
    if (b.markCount !== a.markCount) {
      return b.markCount - a.markCount;
    }
    return parseTime(b.lastMarkedAt) - parseTime(a.lastMarkedAt);
  });
};
