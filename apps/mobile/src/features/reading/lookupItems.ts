export interface ReadingLookupLogItem {
  id: number;
  word: string;
  source_type: string;
  source_id?: string | null;
  context_sentence?: string | null;
  created_at: string;
  is_mastered?: boolean;
}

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

const normalizeSentenceKey = (sentence: string): string =>
  sentence.toLowerCase().replace(/\s+/g, " ").trim();

const normalizeLookupText = (value: string): string =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const mapReadingLookupLogsToItems = (
  logs: ReadingLookupLogItem[],
  resolveSentenceIndex: (sentence: string) => number,
  fallbackSourceId: string,
): ReadingLookupItem[] => {
  const dedup = new Map<string, ReadingLookupItem>();

  logs.forEach((log) => {
    const normalizedText = normalizeLookupText(log.word || "");
    if (!normalizedText) {
      return;
    }

    const sentence = (log.context_sentence || "").trim();
    const sentenceIndex = sentence ? resolveSentenceIndex(sentence) : 0;
    const sourceId = (log.source_id || fallbackSourceId || "").trim();
    if (!sourceId) {
      return;
    }

    const semanticKey = `${normalizedText}|${sourceId}|${sentenceIndex}|${
      sentence ? normalizeSentenceKey(sentence) : "_"
    }`;

    const existing = dedup.get(semanticKey);
    if (existing) {
      existing.count += 1;
      existing.isMastered = existing.isMastered || Boolean(log.is_mastered);

      const existingTs = new Date(existing.createdAt).getTime();
      const nextTs = new Date(log.created_at).getTime();
      if (nextTs > existingTs) {
        existing.id = log.id;
        existing.key = `id:${log.id}`;
        if (sentence) {
          existing.sentence = sentence;
        }
      }
      if (nextTs < existingTs) {
        existing.createdAt = log.created_at;
      }
      return;
    }

    dedup.set(semanticKey, {
      key: `id:${log.id}`,
      id: log.id,
      text: normalizedText,
      sentence,
      sentenceIndex,
      sourceId,
      createdAt: log.created_at,
      count: 1,
      isMastered: Boolean(log.is_mastered),
    });
  });

  return Array.from(dedup.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
};

export const filterOutMasteredLookupItems = (
  items: ReadingLookupItem[],
): ReadingLookupItem[] => items.filter((item) => !item.isMastered);

export const getMasteredLookupTexts = (
  logs: ReadingLookupLogItem[],
): Set<string> => {
  const mastered = new Set<string>();
  logs.forEach((log) => {
    if (!log.is_mastered) {
      return;
    }
    const normalized = normalizeLookupText(log.word || "");
    if (normalized) {
      mastered.add(normalized);
    }
  });
  return mastered;
};

export const shouldFetchNextLookupLogPage = (
  receivedCount: number,
  limit: number,
) => limit > 0 && receivedCount === limit;

export const removeKnownLookupItems = (
  items: ReadingLookupItem[],
  word: string,
): ReadingLookupItem[] => {
  const normalizedWord = normalizeLookupText(word);
  if (!normalizedWord) {
    return items;
  }
  return items.filter((item) => normalizeLookupText(item.text) !== normalizedWord);
};

export const attachLookupId = (
  items: ReadingLookupItem[],
  optimisticKey: string,
  id: number,
): ReadingLookupItem[] => {
  const optimisticIdx = items.findIndex((item) => item.key === optimisticKey);
  if (optimisticIdx < 0) {
    return items;
  }

  const existingIdx = items.findIndex(
    (item, idx) => idx !== optimisticIdx && item.id === id,
  );
  if (existingIdx >= 0) {
    const next = [...items];
    next[existingIdx] = {
      ...next[existingIdx],
      count: next[existingIdx].count + next[optimisticIdx].count,
    };
    next.splice(optimisticIdx, 1);
    return next;
  }

  const next = [...items];
  next[optimisticIdx] = {
    ...next[optimisticIdx],
    id,
    key: `id:${id}`,
  };
  return next;
};

export const upsertLookupItem = (
  prev: ReadingLookupItem[],
  input: UpsertLookupInput,
): ReadingLookupItem[] => {
  const now = input.createdAt || new Date().toISOString();
  const normalizedText = normalizeLookupText(input.text);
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
      id: input.id ?? next[idx].id,
      key: input.id !== undefined ? `id:${input.id}` : next[idx].key,
      createdAt: next[idx].createdAt || now,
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
      count: 1,
    },
  ];
};
