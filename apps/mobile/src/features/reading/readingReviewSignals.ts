import type {
  AddReadingReviewSignalInput,
  ReadingReviewSignalMap,
  ReadingReviewSignalPayload,
} from "@lumoralingo/shared";
import type { ReadingLookupItem } from "./lookupItems";

export {
  addReadingReviewSignal,
  getReadingReviewSignalKey,
  removeReadingReviewSignal,
} from "@lumoralingo/shared";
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
    text: signal.signal_text,
    sentence: signal.sentence_text,
    sentenceIndex: signal.sentence_index,
    sourceId,
    createdAt: "",
    count: signal.mark_count,
  }));
