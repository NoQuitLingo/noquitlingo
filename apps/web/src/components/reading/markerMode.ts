export interface ReadingLookupItem {
  key: string;
  id?: number;
  text: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  createdAt: string;
  lastLookedUpAt?: string;
  count: number;
  isMastered?: boolean;
}

export interface UpsertLookupInput {
  key: string;
  id?: number;
  text: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  createdAt?: string;
}

export const upsertLookupItem = (
  prev: ReadingLookupItem[],
  input: UpsertLookupInput,
): ReadingLookupItem[] => {
  const now = input.createdAt || new Date().toISOString();
  const normalizedText = input.text.toLowerCase().trim();
  const normalizedSourceId = input.sourceId.trim();
  const idx = prev.findIndex(
    (item) =>
      (input.id !== undefined && item.id === input.id) ||
      (input.id === undefined && item.key === input.key) ||
      (item.text.toLowerCase().trim() === normalizedText &&
        item.sourceId.trim() === normalizedSourceId &&
        item.sentenceIndex === input.sentenceIndex),
  );

  if (idx >= 0) {
    const next = [...prev];
    next[idx] = {
      ...next[idx],
      sentence: input.sentence || next[idx].sentence,
      sentenceIndex: input.sentenceIndex,
      sourceId: input.sourceId,
      createdAt: next[idx].createdAt || now,
      lastLookedUpAt: now,
      count: next[idx].count + 1,
    };
    return next;
  }

  return [
    ...prev,
    {
      key: input.key,
      id: input.id,
      text: input.text,
      sentence: input.sentence,
      sentenceIndex: input.sentenceIndex,
      sourceId: input.sourceId,
      createdAt: now,
      lastLookedUpAt: now,
      count: 1,
    },
  ];
};

export const applyLookupToStudySets = (
  studyWordSet: Set<string>,
  studyPhraseSet: Set<string>,
  normalizedText: string,
) => {
  const nextWordSet = new Set(studyWordSet);
  const nextPhraseSet = new Set(studyPhraseSet);
  if (normalizedText.includes(" ")) {
    nextPhraseSet.add(normalizedText);
  } else {
    nextWordSet.add(normalizedText);
  }
  return {
    wordSet: nextWordSet,
    phraseSet: nextPhraseSet,
  };
};

export const attachLookupId = (
  prev: ReadingLookupItem[],
  optimisticKey: string,
  id: number,
): ReadingLookupItem[] => {
  const optimisticIdx = prev.findIndex((item) => item.key === optimisticKey);
  if (optimisticIdx < 0) {
    return prev;
  }

  const existingIdx = prev.findIndex(
    (item, idx) => idx !== optimisticIdx && item.id === id,
  );

  if (existingIdx >= 0) {
    const next = [...prev];
    next[existingIdx] = {
      ...next[existingIdx],
      createdAt:
        next[optimisticIdx].createdAt > next[existingIdx].createdAt
          ? next[optimisticIdx].createdAt
          : next[existingIdx].createdAt,
      lastLookedUpAt:
        next[optimisticIdx].lastLookedUpAt ||
        next[optimisticIdx].createdAt ||
        next[existingIdx].lastLookedUpAt ||
        next[existingIdx].createdAt,
      count: next[existingIdx].count + next[optimisticIdx].count,
    };
    next.splice(optimisticIdx, 1);
    return next;
  }

  const next = [...prev];
  next[optimisticIdx] = {
    ...next[optimisticIdx],
    id,
    key: `id:${id}`,
  };
  return next;
};

export const removeKnownLookupItems = (
  prev: ReadingLookupItem[],
  knownText: string,
): ReadingLookupItem[] => {
  const normalizedKnown = knownText.toLowerCase().trim();
  if (!normalizedKnown) {
    return prev;
  }
  return prev.filter(
    (item) => item.text.toLowerCase().trim() !== normalizedKnown,
  );
};

export const filterOutMasteredLookupItems = (
  prev: ReadingLookupItem[],
): ReadingLookupItem[] => prev.filter((item) => !item.isMastered);
