export interface UnclearMarkItem {
  mediaRevision?: string | null;
  transcriptRevision?: string | null;
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  markedAtTime?: number;
  startTime: number;
  endTime: number;
  markCount: number;
  jumpCount: number;
  lastMarkedAt: string;
  autoReplayCountUsed: number;
}

export const buildUnclearMarkKey = (params: {
  sentenceIndex: number;
  markedAtTime?: number;
  startTime?: number;
}): string => {
  const anchorTime =
    typeof params.markedAtTime === "number" &&
    Number.isFinite(params.markedAtTime)
      ? params.markedAtTime
      : typeof params.startTime === "number" &&
          Number.isFinite(params.startTime)
        ? params.startTime
        : 0;
  const timeBucket = Math.max(0, Math.floor(anchorTime * 10));
  return `segment:${params.sentenceIndex}:${timeBucket}`;
};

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

export const incrementUnclearMarkJumpCount = (
  prev: UnclearMarkItem[],
  key: string,
): UnclearMarkItem[] => {
  const idx = prev.findIndex((item) => item.key === key);
  if (idx < 0) {
    return prev;
  }

  const next = [...prev];
  const target = next[idx];
  next[idx] = {
    ...target,
    jumpCount: Math.max(0, target.jumpCount || 0) + 1,
  };
  return next;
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

    if (a.key === b.key) return 0;
    return b.key < a.key ? -1 : 1;
  });
};
