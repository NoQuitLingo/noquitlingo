import { describe, expect, it } from "vitest";
import {
  buildPlayerSentenceSequence,
  resolveAdjacentSentenceContext,
  type PlayerSentenceSegment,
} from "./playerSentenceContext";

const segments: PlayerSentenceSegment[] = [
  {
    index: 0,
    text: "Intro paragraph.",
    sentences: ["Intro paragraph.", "Second line."],
  },
  {
    index: 1,
    text: "Third line.",
    sentences: ["Third line.", "Fourth line."],
  },
  {
    index: 2,
    text: "Wrap up.",
    sentences: ["Wrap up."],
  },
];

describe("playerSentenceContext", () => {
  it("builds a linear sentence sequence from player segments", () => {
    expect(buildPlayerSentenceSequence(segments)).toEqual([
      { segmentIndex: 0, sentence: "Intro paragraph." },
      { segmentIndex: 0, sentence: "Second line." },
      { segmentIndex: 1, sentence: "Third line." },
      { segmentIndex: 1, sentence: "Fourth line." },
      { segmentIndex: 2, sentence: "Wrap up." },
    ]);
  });

  it("returns previous and next sentence for a middle sentence", () => {
    expect(resolveAdjacentSentenceContext(segments, 1, "Third line.")).toEqual({
      prevSentence: "Second line.",
      nextSentence: "Fourth line.",
    });
  });

  it("crosses segment boundaries when resolving adjacent context", () => {
    expect(resolveAdjacentSentenceContext(segments, 1, "Fourth line.")).toEqual(
      {
        prevSentence: "Third line.",
        nextSentence: "Wrap up.",
      },
    );
  });

  it("prefers the occurrence closest to the active segment when text repeats", () => {
    const repeatedSegments: PlayerSentenceSegment[] = [
      {
        index: 0,
        text: "We begin.",
        sentences: ["Same sentence.", "Before active."],
      },
      {
        index: 1,
        text: "Active block.",
        sentences: ["After active.", "Same sentence."],
      },
    ];

    expect(
      resolveAdjacentSentenceContext(repeatedSegments, 1, "Same sentence."),
    ).toEqual({
      prevSentence: "After active.",
      nextSentence: null,
    });
  });
});
