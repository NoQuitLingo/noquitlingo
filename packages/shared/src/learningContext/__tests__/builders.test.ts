import { describe, expect, it } from "vitest";

import {
  buildFocusedSentenceLearningContextFocus,
  buildMediaLearningContextFocus,
  buildReadingLearningContextFocus,
  buildVisualTextRegionLearningContextFocus,
} from "../builders";

describe("LearningContext scene builders", () => {
  it("centers a ten-sentence reading window on the direct lookup index", () => {
    const focus = buildReadingLearningContextFocus({
      sentences: Array.from({ length: 30 }, (_, index) => `Sentence ${index}.`),
      visibleRange: { start: 0, end: 2 },
      selectedLookup: {
        term: "opaque",
        sentenceIndex: 20,
        sentenceText: "Sentence 20.",
      },
    });

    expect(focus.sentences).toHaveLength(10);
    expect(focus.sentences.some((entry) => entry.index === 20)).toBe(true);
    expect(focus.currentSentence?.index).toBe(20);
  });

  it("centers a seven-segment media window and normalizes invalid times", () => {
    const focus = buildMediaLearningContextFocus({
      sourceType: "podcast",
      playback: { isPlaying: true, positionSec: 15 },
      activeSegmentIndex: 8,
      segments: Array.from({ length: 20 }, (_, index) => ({
        index,
        text: `Segment   ${index}.`,
        startSeconds: index,
        endSeconds: index === 8 ? index - 1 : index + 0.5,
      })),
    });

    expect(focus.surroundingSegments).toHaveLength(7);
    expect(focus.activeSegment?.index).toBe(8);
    expect(focus.activeSegment?.text).toBe("Segment 8.");
    expect(focus.activeSegment?.endSec).toBe(8);
  });

  it("keeps previous/current/next for study and only current for review", () => {
    const sentences = Array.from({ length: 8 }, (_, index) => ({
      index,
      text: `Sentence ${index}.`,
    }));
    const study = buildFocusedSentenceLearningContextFocus({
      kind: "sentence_study",
      sentences,
      currentSentenceIndex: 4,
    });
    const review = buildFocusedSentenceLearningContextFocus({
      kind: "review",
      sentences,
      currentSentenceIndex: 4,
    });

    expect(study.sentences.map((entry) => entry.index)).toEqual([3, 4, 5]);
    expect(review.sentences.map((entry) => entry.index)).toEqual([4]);
  });

  it("keeps only the focused visual region and page", () => {
    const focus = buildVisualTextRegionLearningContextFocus({
      kind: "comic",
      pageIndex: 7,
      regionText: "  OCR   region  ",
    });

    expect(focus).toEqual({
      type: "comic",
      pageIndex: 7,
      region: { text: "OCR region" },
      selectedLookup: undefined,
    });
  });
});
