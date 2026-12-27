import type {
  AddReadingReviewSignalInput,
  ReadingReviewSignalMap,
  ReadingReviewSignalPayload,
} from "@noquitlingo/shared";
import type { ReadingLookupItem } from "./lookupItems";

export {
  addReadingReviewSignal,
  getReadingReviewSignalKey,
  removeReadingReviewSignal,
  replaceReadingReviewSignal,
} from "@noquitlingo/shared";
export type {
  AddReadingReviewSignalInput,
  ReadingReviewSignalMap,
  ReadingReviewSignalPayload,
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
    text: signal.normalized_query,
    sentence: signal.sentence_text,
    sentenceIndex: signal.sentence_index,
    sourceId,
    createdAt: "",
    count: 1,
  }));
