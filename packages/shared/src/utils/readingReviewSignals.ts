import {
  canonicalizeText,
  identifyLexicalItem,
  type LearningLanguage,
} from "@lumoralingo/language-core";

export interface ReadingReviewSignalPayload {
  signal_key: string;
  query_type: "word" | "phrase";
  normalized_query: string;
  sentence_index: number;
  sentence_text: string;
  observed_at: string;
  metadata: Record<string, unknown>;
}

export type ReadingReviewSignalMap = Record<string, ReadingReviewSignalPayload>;

export interface AddReadingReviewSignalInput {
  sourceId: string;
  sentenceIndex: number;
  sentence: string;
  text: string;
  learningLanguage?: LearningLanguage;
}

export const getReadingReviewSignalKey = ({
  sourceId,
  sentenceIndex,
  text,
  learningLanguage,
}: Pick<
  AddReadingReviewSignalInput,
  "sourceId" | "sentenceIndex" | "text" | "learningLanguage"
>) => {
  const normalizedSourceId = sourceId.trim();
  const normalizedIndex = Number.isFinite(sentenceIndex)
    ? Math.max(0, Math.floor(sentenceIndex))
    : 0;
  const { canonicalText: normalizedText, itemType: queryType } =
    identifyLexicalItem(text, learningLanguage);
  return `reading-evidence-v1:${JSON.stringify([
    normalizedSourceId,
    normalizedIndex,
    queryType,
    normalizedText,
  ])}`;
};

export const addReadingReviewSignal = (
  current: ReadingReviewSignalMap,
  input: AddReadingReviewSignalInput,
): ReadingReviewSignalMap => {
  const sourceId = input.sourceId.trim();
  const signalText = canonicalizeText(input.text, input.learningLanguage);
  if (!sourceId || !signalText) return current;

  const sentenceIndex = Number.isFinite(input.sentenceIndex)
    ? Math.max(0, Math.floor(input.sentenceIndex))
    : 0;
  const signalKey = getReadingReviewSignalKey({
    sourceId,
    sentenceIndex,
    text: signalText,
    learningLanguage: input.learningLanguage,
  });
  if (current[signalKey]) return current;

  return {
    ...current,
    [signalKey]: {
      signal_key: signalKey,
      query_type: identifyLexicalItem(signalText, input.learningLanguage)
        .itemType,
      normalized_query: signalText,
      sentence_index: sentenceIndex,
      sentence_text: input.sentence || signalText,
      observed_at: "",
      metadata: {
        source_id: sourceId,
      },
    },
  };
};

export const removeReadingReviewSignal = (
  current: ReadingReviewSignalMap,
  signalKey: string,
): ReadingReviewSignalMap => {
  if (!current[signalKey]) return current;
  const next = { ...current };
  delete next[signalKey];
  return next;
};

export const replaceReadingReviewSignal = (
  current: ReadingReviewSignalMap,
  optimisticSignalKey: string,
  persisted: ReadingReviewSignalPayload,
): ReadingReviewSignalMap => {
  const next = { ...current };
  delete next[optimisticSignalKey];
  next[persisted.signal_key] = persisted;
  return next;
};
