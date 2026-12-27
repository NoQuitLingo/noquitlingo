import { describe, expect, it } from "vitest";

import { buildAudioSegments, getSegmentSentences } from "./segmentText";

it("keeps word times only on the exact podcast sentence, with audio-only indexing", () => {
  const row = {
    type: "audio_segment" as const,
    text: "Go now",
    timed_spans: [{ text_start: 0, text_end: 2, start_ms: 100, end_ms: 300 }],
    start_time: 0,
    end_time: 1,
  };
  const result = buildAudioSegments(
    [
      { type: "heading", text: "Title" },
      row,
      { ...row, sentences: ["Go", "now"] },
      { ...row, sentences: ["Allez"] },
    ],
    "podcast",
  );
  expect(result.map((segment) => segment.timedSpans)).toEqual([
    row.timed_spans,
    undefined,
    undefined,
  ]);
  expect(buildAudioSegments([row], "audiobook")[0].timedSpans).toBeUndefined();
});

describe("getSegmentSentences", () => {
  it("falls back to the segment text when the sentence array is empty", () => {
    expect(
      getSegmentSentences({
        text: "Visible transcript line",
        sentences: [],
      }),
    ).toEqual(["Visible transcript line"]);
  });

  it("filters blank sentence entries before rendering", () => {
    expect(
      getSegmentSentences({
        text: "Fallback line",
        sentences: ["", "  ", "Real transcript line"],
      }),
    ).toEqual(["Real transcript line"]);
  });
});
