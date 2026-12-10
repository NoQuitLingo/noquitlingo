import { canonicalizeLexicalText } from "@lumoralingo/shared";

export interface ReadingLookupLogItem {
  id: number;
  word: string;
  source_type: string;
  source_id?: string | null;
  context_sentence?: string | null;
  created_at: string;
  lookup_count?: number;
  first_looked_up_at?: string;
  last_looked_up_at?: string;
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

const normalizeSentenceText = (sentence: string): string =>
  sentence.replace(/\s+/g, " ").trim();

const normalizeSentenceKey = (sentence: string): string =>
  normalizeSentenceText(sentence).toLowerCase();

const normalizeLookupText = (value: string): string =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const createReadingSentenceIndexResolver = (sentences: string[]) => {
  const exact = new Map<string, { index: number; duplicate: boolean }>();
  const lowercase = new Map<string, { index: number; duplicate: boolean }>();

  const record = (
    map: Map<string, { index: number; duplicate: boolean }>,
    key: string,
    index: number,
  ) => {
    const existing = map.get(key);
    if (existing) {
      existing.duplicate = true;
    } else {
      map.set(key, { index, duplicate: false });
    }
  };

  sentences.forEach((sentence, index) => {
    const key = normalizeSentenceText(sentence);
    if (key) {
      record(exact, key, index);
      record(lowercase, key.toLowerCase(), index);
    }
  });

  const findEntry = (sentence: string) => {
    const normalized = normalizeSentenceText(sentence);
    if (!normalized) {
      return null;
    }
    return (
      exact.get(normalized) ?? lowercase.get(normalized.toLowerCase()) ?? null
    );
  };

  return {
    resolve: (sentence: string): number => findEntry(sentence)?.index ?? 0,
    findUnique: (sentence: string): number | null => {
      const entry = findEntry(sentence);
      return entry && !entry.duplicate ? entry.index : null;
    },
  };
};

const STRICT_EPUB_SOURCE_ID =
  /^epub:([0-9a-f]{16})(?:@u([1-9]\d*))?:(?:0|[1-9]\d*)$/;

const parseEpubUnitModel = (
  sourceId: string,
): { artifactId: string; version: string } | null => {
  const match = STRICT_EPUB_SOURCE_ID.exec(sourceId);
  if (!match || match[2] === "1") {
    return null;
  }
  return {
    artifactId: match[1],
    version: match[2] || "1",
  };
};

const isCrossModelEpubSource = (
  candidateSourceId: string,
  currentSourceId: string,
): boolean => {
  const candidate = parseEpubUnitModel(candidateSourceId);
  const current = parseEpubUnitModel(currentSourceId);
  return Boolean(
    candidate &&
    current &&
    candidate.artifactId === current.artifactId &&
    candidate.version !== current.version,
  );
};

export const getReadingLookupLogScope = (
  sourceId: string,
): "unit" | "current_book" =>
  parseEpubUnitModel(sourceId.trim()) ? "current_book" : "unit";

export const mapReadingLookupLogsToItems = (
  logs: ReadingLookupLogItem[],
  resolveSentenceIndex: (sentence: string) => number | null,
  fallbackSourceId: string,
): ReadingLookupItem[] => {
  const dedup = new Map<string, ReadingLookupItem>();
  const latestTimestampByKey = new Map<string, number>();
  const currentSourceId = fallbackSourceId.trim();

  logs.forEach((log) => {
    const normalizedText = normalizeLookupText(log.word || "");
    if (!normalizedText) {
      return;
    }

    const sentence = (log.context_sentence || "").trim();
    const sourceId = (log.source_id || fallbackSourceId || "").trim();
    if (!sourceId) {
      return;
    }
    const resolvedSentenceIndex = sentence
      ? resolveSentenceIndex(sentence)
      : null;
    const hasResolvedSentence =
      typeof resolvedSentenceIndex === "number" &&
      Number.isFinite(resolvedSentenceIndex) &&
      resolvedSentenceIndex >= 0;
    if (
      sourceId !== currentSourceId &&
      (!hasResolvedSentence ||
        !isCrossModelEpubSource(sourceId, currentSourceId))
    ) {
      return;
    }
    const sentenceIndex = hasResolvedSentence
      ? Math.floor(resolvedSentenceIndex)
      : 0;

    const semanticKey = `${normalizedText}|${sourceId}|${sentenceIndex}|${
      sentence ? normalizeSentenceKey(sentence) : "_"
    }`;

    const lookupCount =
      typeof log.lookup_count === "number" &&
      Number.isFinite(log.lookup_count) &&
      log.lookup_count >= 1
        ? Math.floor(log.lookup_count)
        : 1;
    const firstLookedUpAt = log.first_looked_up_at || log.created_at;
    const lastLookedUpAt = log.last_looked_up_at || log.created_at;
    const firstTimestamp = new Date(firstLookedUpAt).getTime();
    const lastTimestamp = new Date(lastLookedUpAt).getTime();

    const existing = dedup.get(semanticKey);
    if (existing) {
      existing.count += lookupCount;
      existing.isMastered = existing.isMastered || Boolean(log.is_mastered);

      const existingLatestTimestamp =
        latestTimestampByKey.get(semanticKey) ??
        new Date(existing.lastLookedUpAt || existing.createdAt).getTime();
      if (lastTimestamp > existingLatestTimestamp) {
        existing.id = log.id;
        existing.key = `id:${log.id}`;
        existing.lastLookedUpAt = lastLookedUpAt;
        latestTimestampByKey.set(semanticKey, lastTimestamp);
        if (sentence) {
          existing.sentence = sentence;
        }
      }
      if (firstTimestamp < new Date(existing.createdAt).getTime()) {
        existing.createdAt = firstLookedUpAt;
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
      createdAt: firstLookedUpAt,
      lastLookedUpAt,
      count: lookupCount,
      isMastered: Boolean(log.is_mastered),
    });
    latestTimestampByKey.set(semanticKey, lastTimestamp);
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
  const normalizedWord = canonicalizeLexicalText(word);
  if (!normalizedWord) {
    return items;
  }
  return items.filter(
    (item) => canonicalizeLexicalText(item.text) !== normalizedWord,
  );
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
      lastLookedUpAt:
        next[optimisticIdx].lastLookedUpAt || next[optimisticIdx].createdAt,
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
