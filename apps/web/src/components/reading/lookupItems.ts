import type { VocabularyLookupLogItem } from "../../api/client";
import type { ReadingLookupItem } from "./markerMode";

const normalizeSentenceKey = (sentence: string): string =>
  sentence.toLowerCase().replace(/\s+/g, " ").trim();

const STRICT_EPUB_SOURCE_ID =
  /^epub:([0-9a-f]{16})(?:@u([1-9]\d*))?:(?:0|[1-9]\d*)$/;

const parseEpubUnitModel = (
  sourceId: string,
): { artifactId: string; version: string } | null => {
  const match = STRICT_EPUB_SOURCE_ID.exec(sourceId);
  if (!match || match[2] === "1") return null;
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

export const mapVocabularyLookupLogsToItems = (
  logs: VocabularyLookupLogItem[],
  resolveSentenceIndex: (sentence: string) => number | null,
  fallbackSourceId: string,
): ReadingLookupItem[] => {
  const dedup = new Map<string, ReadingLookupItem>();
  const latestTimestampByKey = new Map<string, number>();
  const currentSourceId = fallbackSourceId.trim();

  logs.forEach((log) => {
    const normalizedText = (log.word || "").toLowerCase().trim();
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

export const mergeReadingLookupItems = (
  currentItems: ReadingLookupItem[],
  incomingItems: ReadingLookupItem[],
): ReadingLookupItem[] => {
  const merged = [...currentItems];
  incomingItems.forEach((incoming) => {
    const index = merged.findIndex(
      (existing) =>
        existing.text === incoming.text &&
        existing.sourceId === incoming.sourceId &&
        existing.sentenceIndex === incoming.sentenceIndex &&
        normalizeSentenceKey(existing.sentence) ===
          normalizeSentenceKey(incoming.sentence),
    );
    if (index < 0) {
      merged.push(incoming);
      return;
    }

    const existing = merged[index];
    const existingLastLookedUpAt =
      existing.lastLookedUpAt || existing.createdAt;
    const incomingLastLookedUpAt =
      incoming.lastLookedUpAt || incoming.createdAt;
    merged[index] = {
      ...existing,
      sentence: existing.sentence || incoming.sentence,
      createdAt:
        new Date(existing.createdAt).getTime() <=
        new Date(incoming.createdAt).getTime()
          ? existing.createdAt
          : incoming.createdAt,
      lastLookedUpAt:
        new Date(existingLastLookedUpAt).getTime() >=
        new Date(incomingLastLookedUpAt).getTime()
          ? existingLastLookedUpAt
          : incomingLastLookedUpAt,
      count: existing.count + incoming.count,
      isMastered: existing.isMastered || incoming.isMastered,
    };
  });

  return merged.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
};
