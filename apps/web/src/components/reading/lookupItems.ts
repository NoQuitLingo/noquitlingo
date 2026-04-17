import type { VocabularyLookupLogItem } from "../../api/client";
import type { ReadingLookupItem } from "./markerMode";

const normalizeSentenceKey = (sentence: string): string =>
  sentence.toLowerCase().replace(/\s+/g, " ").trim();

export const mapVocabularyLookupLogsToItems = (
  logs: VocabularyLookupLogItem[],
  resolveSentenceIndex: (sentence: string) => number,
  fallbackSourceId: string,
): ReadingLookupItem[] => {
  const dedup = new Map<string, ReadingLookupItem>();

  logs.forEach((log) => {
    const normalizedText = (log.word || "").toLowerCase().trim();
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
