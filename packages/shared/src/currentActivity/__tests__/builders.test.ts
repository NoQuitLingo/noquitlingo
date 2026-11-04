import { describe, expect, it, vi } from "vitest";
import {
  buildFocusedSentenceActivityState,
  buildMediaActivityState,
  buildReadingActivityState,
} from "../builders";

const makeSentences = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    index: index * 2,
    text: `Sentence ${index}.`,
  }));

describe("prepared activity snapshots", () => {
  it("normalizes a sentence snapshot only once across Reading and Study updates", () => {
    const readText = vi.fn(() => "  A\n sentence.  ");
    const sentences = Array.from({ length: 100 }, (_, index) => ({
      index,
      get text() {
        return readText();
      },
    }));
    buildReadingActivityState({ sentences });
    expect(readText).toHaveBeenCalledTimes(100);
    readText.mockClear();

    const reading = buildReadingActivityState({
      sentences,
      visibleRange: { start: 40, end: 42 },
    });
    const study = buildFocusedSentenceActivityState({
      kind: "sentence_study",
      sentences,
      currentSentenceIndex: 60,
    });
    expect(readText).not.toHaveBeenCalled();
    expect(reading.sentences).toHaveLength(10);
    expect(reading.currentSentence).toEqual({ index: 40, text: "A sentence." });
    expect(study.sentences).toHaveLength(3);
    expect(study.currentSentence?.index).toBe(60);
  });

  it("invalidates preparation when an immutable sentence snapshot is replaced", () => {
    const first = [{ index: 7, text: "Old text." }];
    buildReadingActivityState({ sentences: first });
    const second = [{ ...first[0], text: " New\n text. " }];
    expect(buildReadingActivityState({ sentences: second }).sentences).toEqual([
      { index: 7, text: "New text." },
    ]);
    expect(buildReadingActivityState({ sentences: first }).sentences).toEqual([
      { index: 7, text: "Old text." },
    ]);
  });

  it("preserves original offsets while filtering blanks and invalid explicit indices", () => {
    const result = buildReadingActivityState({
      sentences: [
        "  First\n sentence. ",
        "  ",
        { text: "Third.", index: -1 },
        { text: " Last. ", index: 12.8 },
      ],
      visibleRange: { start: 12, end: 2 },
      sentenceCount: 20,
    });
    expect(result.sentences).toEqual([
      { index: 0, text: "First sentence." },
      { index: 2, text: "Third." },
      { index: 12, text: "Last." },
    ]);
    expect(result.sentenceCount).toBe(20);
    expect(result.visibleRange).toEqual({ start: 2, end: 12 });
    expect(result.currentSentence).toEqual({ index: 12, text: "Last." });
  });

  it("centers on an explicit selected index rather than its array offset", () => {
    const result = buildReadingActivityState({
      sentences: makeSentences(30),
      selectedLookup: { term: "target", sentenceIndex: 42 },
      visibleRange: { start: 0, end: 2 },
    });
    expect(result.sentences.map((s) => s.index)).toEqual([
      32, 34, 36, 38, 40, 42, 44, 46, 48, 50,
    ]);
    expect(result.currentSentence?.index).toBe(42);
  });

  it("retains missing-index positional fallback without inventing an exact current sentence", () => {
    const result = buildReadingActivityState({
      sentences: makeSentences(30),
      selectedLookup: { term: "missing", sentenceIndex: 999 },
      visibleRange: { start: 0, end: 2 },
    });
    expect(result.sentences.map((s) => s.index)).toEqual([
      40, 42, 44, 46, 48, 50, 52, 54, 56, 58,
    ]);
    expect(result.currentSentence).toBeUndefined();
  });

  it("keeps the first occurrence when explicit indices are duplicated", () => {
    const sentences = [{ index: 20, text: "First." }, ...makeSentences(25)];
    const reading = buildReadingActivityState({
      sentences,
      selectedLookup: { term: "first", sentenceIndex: 20 },
    });
    const study = buildFocusedSentenceActivityState({
      sentences,
      kind: "review",
      currentSentenceIndex: 20,
    });
    expect(reading.currentSentence?.text).toBe("First.");
    expect(reading.sentences[0].text).toBe("First.");
    expect(study.sentences).toEqual([{ index: 20, text: "First." }]);
  });

  it.each(["sentence_study", "review"] as const)(
    "bounds %s windows and clamps missing targets",
    (kind) => {
      const result = buildFocusedSentenceActivityState({
        sentences: makeSentences(20),
        kind,
        currentSentenceIndex: 999,
      });
      expect(result.currentSentence?.index).toBe(38);
      expect(result.sentences).toHaveLength(kind === "review" ? 1 : 3);
    },
  );

  it("handles empty snapshots and invalid anchors without a fabricated sentence", () => {
    const sentences = [" "];
    expect(
      buildReadingActivityState({
        sentences,
        visibleRange: { start: NaN, end: 2 },
      }),
    ).toMatchObject({
      sentenceCount: 0,
      sentences: [],
      currentSentence: undefined,
      visibleRange: undefined,
    });
    expect(
      buildFocusedSentenceActivityState({
        sentences,
        kind: "review",
        currentSentenceIndex: 5,
      }),
    ).toMatchObject({ sentences: [], currentSentence: undefined });
    expect(
      buildMediaActivityState({ segments: [], playback: { isPlaying: false } }),
    ).toMatchObject({ surroundingSegments: [], activeSegment: undefined });
  });

  it("normalizes a transcript only once while playback and selection continue updating", () => {
    const readText = vi.fn(() => " A\n segment. ");
    const segments = Array.from({ length: 100 }, (_, index) => ({
      index: index * 2,
      get text() {
        return readText();
      },
      startSeconds: index * 5,
      endSeconds: index * 5 + 4,
    }));
    buildMediaActivityState({ segments, playback: { isPlaying: false } });
    expect(readText).toHaveBeenCalledTimes(100);
    readText.mockClear();
    const result = buildMediaActivityState({
      segments,
      playback: { isPlaying: true, positionSec: 205 },
      activeSegmentIndex: 82,
    });
    expect(readText).not.toHaveBeenCalled();
    expect(result.activeSegment).toEqual({
      index: 82,
      text: "A segment.",
      startSec: 205,
      endSec: 209,
    });
    expect(result.surroundingSegments).toHaveLength(7);
    expect(result.playback.positionSec).toBe(205);
  });

  it("projects reveal visibility only on the bounded transcript window without changing cached text", () => {
    const segments = Array.from({ length: 100 }, (_, index) => ({
      index,
      text: `Segment ${index}.`,
    }));
    const input = {
      segments,
      playback: { isPlaying: true },
      activeSegmentIndex: 40,
    };
    const masked = buildMediaActivityState({
      ...input,
      transcriptVisibility: "mask",
      manuallyRevealedSegmentIndexes: new Set([39, 90]),
      replayRevealedSegmentIndexes: new Set([41]),
    });
    expect(masked.transcriptVisibility).toBe("mask");
    expect(masked.activeSegment?.textVisible).toBe(false);
    expect(
      masked.surroundingSegments.map(({ index, textVisible }) => [
        index,
        textVisible,
      ]),
    ).toEqual([
      [37, false],
      [38, false],
      [39, true],
      [40, false],
      [41, true],
      [42, false],
      [43, false],
    ]);
    const shown = buildMediaActivityState({
      ...input,
      transcriptVisibility: "show",
    });
    expect(
      shown.surroundingSegments.every((segment) => segment.textVisible),
    ).toBe(true);
    expect(buildMediaActivityState(input).activeSegment).not.toHaveProperty(
      "textVisible",
    );
  });

  it("preserves timing normalization, sparse indices and first duplicate selection", () => {
    const segments = [
      { index: 7, text: " First. ", startSeconds: 5, endSeconds: 2 },
      { index: 7, text: "Second.", startSeconds: 9, endSeconds: 10 },
      { text: " ", startSeconds: 11 },
      { index: -1, text: "Third.", startSeconds: -1, endSeconds: 12 },
    ];
    const result = buildMediaActivityState({
      segments,
      activeSegmentIndex: 7,
      playback: { isPlaying: false, positionSec: -2, durationSec: NaN },
      subtitleOffsetSeconds: -0.25,
    });
    expect(result.activeSegment).toEqual({
      index: 7,
      text: "First.",
      startSec: 5,
      endSec: 5,
    });
    expect(result.surroundingSegments[2]).toEqual({
      index: 3,
      text: "Third.",
      startSec: undefined,
      endSec: 12,
    });
    expect(result.playback.positionSec).toBeUndefined();
    expect(result.playback.durationSec).toBeUndefined();
    expect(result.subtitleOffsetMs).toBe(-250);
  });

  it("rebuilds transcript timing/text after snapshot replacement", () => {
    const segments = [
      { index: 0, text: "Old.", startSeconds: 1, endSeconds: 2 },
    ];
    buildMediaActivityState({ segments, playback: { isPlaying: true } });
    const replaced = [
      { ...segments[0], text: "New.", startSeconds: 3, endSeconds: 4 },
    ];
    expect(
      buildMediaActivityState({
        segments: replaced,
        playback: { isPlaying: true },
      }).activeSegment,
    ).toEqual({ index: 0, text: "New.", startSec: 3, endSec: 4 });
  });

  it("does not expose cached sentence or media entries to mutations of returned state", () => {
    const sentences = makeSentences(20);
    const first = buildReadingActivityState({
      sentences,
      visibleRange: { start: 0, end: 0 },
    });
    first.sentences[0].text = "corrupted";
    first.currentSentence!.index = 99;
    const next = buildReadingActivityState({
      sentences,
      visibleRange: { start: 0, end: 0 },
    });
    expect(next.sentences[0]).toEqual({ index: 0, text: "Sentence 0." });
    expect(next.currentSentence?.index).toBe(0);
    const study = buildFocusedSentenceActivityState({
      sentences,
      kind: "review",
    });
    study.currentSentence!.text = "corrupted";
    expect(
      buildFocusedSentenceActivityState({ sentences, kind: "review" })
        .currentSentence?.text,
    ).toBe("Sentence 0.");
    const media = buildMediaActivityState({
      segments: sentences,
      playback: { isPlaying: true },
    });
    media.activeSegment!.text = "corrupted";
    media.surroundingSegments[0].index = 99;
    const nextMedia = buildMediaActivityState({
      segments: sentences,
      playback: { isPlaying: true },
    });
    expect(nextMedia.activeSegment?.text).toBe("Sentence 0.");
    expect(nextMedia.surroundingSegments[0].index).toBe(0);
  });
});
