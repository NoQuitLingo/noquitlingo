import type { ReadingLookupItem } from "./lookupItems";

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

interface AddReadingReviewSignalInput {
  sourceId: string;
  sentenceIndex: number;
  sentence: string;
  text: string;
}

const normalizeSignalText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const addReadingReviewSignal = (
  current: ReadingReviewSignalMap,
  input: AddReadingReviewSignalInput,
): ReadingReviewSignalMap => {
  const sourceId = input.sourceId.trim();
  const signalText = normalizeSignalText(input.text);
  if (!sourceId || !signalText) {
    return current;
  }

  const sentenceIndex = Number.isFinite(input.sentenceIndex)
    ? Math.max(0, Math.floor(input.sentenceIndex))
    : 0;
  const signalKey = `${sourceId}:${sentenceIndex}:${signalText}`;
  if (current[signalKey]) {
    return current;
  }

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

// Present session review signals as lookup items so the reading renderer can
// highlight looked-up words/phrases during Article review without reading from
// the global vocabulary log. Mirrors the shape produced for normal lookups.
export const reviewSignalsToLookupItems = (
  signals: ReadingReviewSignalPayload[],
  sourceId: string,
): ReadingLookupItem[] =>
  signals.map((signal) => ({
    key: signal.signal_key,
    text: signal.signal_text,
    sentence: signal.sentence_text,
    sentenceIndex: signal.sentence_index,
    sourceId,
    createdAt: "",
    count: signal.mark_count,
  }));
