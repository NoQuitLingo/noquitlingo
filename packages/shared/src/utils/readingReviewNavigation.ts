import {
  canonicalizeText,
  identifyLexicalItem,
  type LearningLanguage,
} from "@lumoralingo/language-core";

export type ReadingReviewHighlightDirection = "up" | "down";

interface ReadingReviewHighlightCandidate {
  sentenceIndex: number;
}

export interface ReadingReviewStudyTarget {
  normalized_query: string;
  query_type?: "word" | "phrase";
}

export interface ReadingReviewTargetStudySets {
  wordSet: Set<string>;
  phraseSet: Set<string>;
}

export interface ReadingReviewAgendaTarget extends ReadingReviewStudyTarget {
  sentence_index: number;
  sentence_text: string;
}

export interface ReadingReviewAgendaSignal extends ReadingReviewStudyTarget {
  sentence_index: number;
}

export interface ReadingReviewAgendaItem {
  key: string;
  queryType: "word" | "phrase";
  text: string;
  sentenceIndex: number;
  sentenceText: string;
  wasLookedUpAgain: boolean;
}

const normalizeReviewTarget = (value: string): string =>
  canonicalizeText(value || "");

const normalizeSentenceIndex = (
  value: number | null | undefined,
): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const normalized = Math.floor(value);
  return normalized >= 0 ? normalized : null;
};

const getReadingReviewAgendaKey = ({
  normalizedQuery,
  queryType,
  sentenceIndex,
}: {
  normalizedQuery: string;
  queryType: "word" | "phrase";
  sentenceIndex: number;
}): string => JSON.stringify([sentenceIndex, queryType, normalizedQuery]);

export const getReadingReviewTargetAgenda = (
  targets: ReadingReviewAgendaTarget[],
  signals: ReadingReviewAgendaSignal[],
): ReadingReviewAgendaItem[] => {
  const lookedUpAgainKeys = new Set<string>();
  signals.forEach((signal) => {
    const normalizedQuery = normalizeReviewTarget(signal.normalized_query);
    const sentenceIndex = normalizeSentenceIndex(signal.sentence_index);
    if (!normalizedQuery || sentenceIndex === null) return;
    const queryType =
      signal.query_type ?? identifyLexicalItem(normalizedQuery).itemType;
    lookedUpAgainKeys.add(
      getReadingReviewAgendaKey({
        normalizedQuery,
        queryType,
        sentenceIndex,
      }),
    );
  });

  const seen = new Set<string>();
  const agenda: ReadingReviewAgendaItem[] = [];
  targets.forEach((target) => {
    const text = normalizeReviewTarget(target.normalized_query);
    const sentenceIndex = normalizeSentenceIndex(target.sentence_index);
    if (!text || sentenceIndex === null) return;
    const queryType = target.query_type ?? identifyLexicalItem(text).itemType;
    const key = getReadingReviewAgendaKey({
      normalizedQuery: text,
      queryType,
      sentenceIndex,
    });
    if (seen.has(key)) return;
    seen.add(key);
    agenda.push({
      key,
      queryType,
      text,
      sentenceIndex,
      sentenceText: String(target.sentence_text || "").trim() || text,
      wasLookedUpAgain: lookedUpAgainKeys.has(key),
    });
  });
  return agenda;
};

export const getReadingReviewTargetStudySets = (
  targets: ReadingReviewStudyTarget[],
  language?: LearningLanguage | null,
): ReadingReviewTargetStudySets => {
  const wordSet = new Set<string>();
  const phraseSet = new Set<string>();

  if (language === null) return { wordSet, phraseSet };
  targets.forEach((target) => {
    const normalized = canonicalizeText(target.normalized_query, language);
    if (!normalized) return;

    if (
      (target.query_type ??
        identifyLexicalItem(normalized, language).itemType) === "phrase"
    ) {
      phraseSet.add(normalized);
    } else {
      wordSet.add(normalized);
    }
  });

  return { wordSet, phraseSet };
};

export const getReadingReviewHighlightSentenceIndexes = (
  candidates: ReadingReviewHighlightCandidate[],
  sentenceCount: number,
): number[] => {
  if (!Number.isFinite(sentenceCount) || sentenceCount <= 0) {
    return [];
  }

  const indexes = new Set<number>();
  candidates.forEach((candidate) => {
    const sentenceIndex = normalizeSentenceIndex(candidate.sentenceIndex);
    if (sentenceIndex !== null && sentenceIndex < sentenceCount) {
      indexes.add(sentenceIndex);
    }
  });
  return Array.from(indexes).sort((left, right) => left - right);
};

export const getReadingReviewResumeSentenceIndex = ({
  sentenceIndexes,
  progressSentenceIndex,
}: {
  sentenceIndexes: number[];
  progressSentenceIndex: number | null;
}): number | null => {
  const progressIndex = normalizeSentenceIndex(progressSentenceIndex);
  const normalizedIndexes = Array.from(
    new Set(
      sentenceIndexes
        .map((sentenceIndex) => normalizeSentenceIndex(sentenceIndex))
        .filter(
          (sentenceIndex): sentenceIndex is number => sentenceIndex !== null,
        ),
    ),
  ).sort((left, right) => left - right);

  if (normalizedIndexes.length === 0) {
    return progressIndex;
  }
  if (progressIndex === null) {
    return normalizedIndexes[0];
  }
  if (normalizedIndexes.includes(progressIndex)) {
    return progressIndex;
  }
  return (
    normalizedIndexes.find((sentenceIndex) => sentenceIndex > progressIndex) ??
    normalizedIndexes[normalizedIndexes.length - 1]
  );
};

export const getReadingReviewHighlightNavigationTarget = ({
  sentenceIndexes,
  currentSentenceIndex,
  navigatedSentenceIndex,
  direction,
}: {
  sentenceIndexes: number[];
  currentSentenceIndex: number | null;
  navigatedSentenceIndex: number | null;
  direction: ReadingReviewHighlightDirection;
}): number | null => {
  if (sentenceIndexes.length === 0) {
    return null;
  }

  const normalizedCursor = normalizeSentenceIndex(navigatedSentenceIndex);
  if (normalizedCursor !== null && sentenceIndexes.includes(normalizedCursor)) {
    const cursorIndex = sentenceIndexes.indexOf(normalizedCursor);
    const targetIndex =
      direction === "down" ? cursorIndex + 1 : cursorIndex - 1;
    return sentenceIndexes[targetIndex] ?? null;
  }

  const currentIndex = normalizeSentenceIndex(currentSentenceIndex);
  if (currentIndex === null) {
    return direction === "down"
      ? sentenceIndexes[0]
      : sentenceIndexes[sentenceIndexes.length - 1];
  }

  if (direction === "down") {
    return sentenceIndexes.find((index) => index > currentIndex) ?? null;
  }

  for (let index = sentenceIndexes.length - 1; index >= 0; index -= 1) {
    if (sentenceIndexes[index] < currentIndex) {
      return sentenceIndexes[index];
    }
  }
  return null;
};
