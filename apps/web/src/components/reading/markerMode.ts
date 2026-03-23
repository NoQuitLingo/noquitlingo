export interface ReadingLookupItem {
  key: string;
  id?: number;
  text: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  createdAt: string;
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
  const idx = prev.findIndex(
    (item) =>
      (input.id !== undefined && item.id === input.id) ||
      (input.id === undefined && item.key === input.key),
  );

  if (idx >= 0) {
    const next = [...prev];
    next[idx] = {
      ...next[idx],
      sentence: input.sentence || next[idx].sentence,
      sentenceIndex: input.sentenceIndex,
      sourceId: input.sourceId,
      createdAt: now,
      count: next[idx].count + 1,
    };
    return next;
  }

  return [
    {
      key: input.key,
      id: input.id,
      text: input.text,
      sentence: input.sentence,
      sentenceIndex: input.sentenceIndex,
      sourceId: input.sourceId,
      createdAt: now,
      count: 1,
    },
    ...prev,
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
  const idx = prev.findIndex((item) => item.key === optimisticKey);
  if (idx < 0) {
    return prev;
  }
  const next = [...prev];
  next[idx] = {
    ...next[idx],
    id,
    key: `id:${id}`,
  };
  return next;
};
