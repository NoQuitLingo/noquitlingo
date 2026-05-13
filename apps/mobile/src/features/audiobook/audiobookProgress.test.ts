import { describe, expect, it } from "vitest";

import {
  buildAudiobookProgressAnchor,
  getAudiobookResumeSeconds,
  parseAudiobookStartAtSeconds,
} from "./audiobookProgress";

const segments = [
  { startTime: 0, endTime: 4, text: "One" },
  { startTime: 4.5, endTime: 9, text: "Two" },
  { startTime: 10, endTime: 15, text: "Three" },
];

describe("audiobook progress helpers", () => {
  it("distinguishes absent or empty startAt from explicit non-negative values", () => {
    expect(parseAudiobookStartAtSeconds(undefined)).toBeNull();
    expect(parseAudiobookStartAtSeconds("")).toBeNull();
    expect(parseAudiobookStartAtSeconds([])).toBeNull();
    expect(parseAudiobookStartAtSeconds([""])).toBeNull();

    expect(parseAudiobookStartAtSeconds("0")).toBe(0);
    expect(parseAudiobookStartAtSeconds(["12.5"])).toBe(12.5);
  });

  it("ignores invalid or negative startAt values", () => {
    expect(parseAudiobookStartAtSeconds("abc")).toBeNull();
    expect(parseAudiobookStartAtSeconds("-1")).toBeNull();
  });

  it("resumes from the stored sentence anchor start time", () => {
    expect(
      getAudiobookResumeSeconds(
        { anchor: { kind: "sentence", index: 2 } },
        segments,
      ),
    ).toBe(10);
  });

  it("ignores unsupported or out-of-range stored anchors", () => {
    expect(
      getAudiobookResumeSeconds(
        { anchor: { kind: "page", index: 2 } },
        segments,
      ),
    ).toBeNull();
    expect(
      getAudiobookResumeSeconds(
        { anchor: { kind: "sentence", index: 20 } },
        segments,
      ),
    ).toBeNull();
  });

  it("builds a sentence anchor from the current playback time", () => {
    expect(buildAudiobookProgressAnchor(segments, 6)).toEqual({
      kind: "sentence",
      index: 1,
    });
  });

  it("uses the nearest previous segment when playback is between subtitles", () => {
    expect(buildAudiobookProgressAnchor(segments, 9.5)).toEqual({
      kind: "sentence",
      index: 1,
    });
  });
});
