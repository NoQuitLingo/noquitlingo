export interface ReadingReviewSignalPayload {
  signal_type: "reading_review_token";
  signal_key: string;
  sentence_index: number;
  sentence_text: string;
  signal_text: string;
  mark_count: number;
  review_fail_count: number;
  metadata: Record<string, unknown>;
}

export type ReadingReviewSignalMap = Record<string, ReadingReviewSignalPayload>;

export interface AddReadingReviewSignalInput {
  sourceId: string;
  sentenceIndex: number;
  sentence: string;
  text: string;
}

const normalizeSignalText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const getReadingReviewSignalKey = ({
  sourceId,
  sentenceIndex,
  text,
}: Pick<
  AddReadingReviewSignalInput,
  "sourceId" | "sentenceIndex" | "text"
>) => {
  const normalizedSourceId = sourceId.trim();
  const normalizedIndex = Number.isFinite(sentenceIndex)
    ? Math.max(0, Math.floor(sentenceIndex))
    : 0;
  return `${normalizedSourceId}:${normalizedIndex}:${normalizeSignalText(text)}`;
};

export const addReadingReviewSignal = (
  current: ReadingReviewSignalMap,
  input: AddReadingReviewSignalInput,
): ReadingReviewSignalMap => {
  const sourceId = input.sourceId.trim();
  const signalText = normalizeSignalText(input.text);
  if (!sourceId || !signalText) return current;

  const sentenceIndex = Number.isFinite(input.sentenceIndex)
    ? Math.max(0, Math.floor(input.sentenceIndex))
    : 0;
  const signalKey = getReadingReviewSignalKey({
    sourceId,
    sentenceIndex,
    text: signalText,
  });
  if (current[signalKey]) return current;

  return {
    ...current,
    [signalKey]: {
      signal_type: "reading_review_token",
      signal_key: signalKey,
      sentence_index: sentenceIndex,
      sentence_text: input.sentence || signalText,
      signal_text: signalText,
      mark_count: 1,
      review_fail_count: 0,
      metadata: {
        source_id: sourceId,
        is_collocation: signalText.includes(" "),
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
