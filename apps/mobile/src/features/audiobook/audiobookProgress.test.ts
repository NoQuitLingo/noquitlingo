import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildAudiobookProgressAnchor,
  clampAudiobookSeekSeconds,
  getAudiobookResumeSeconds,
  getAudiobookProgressPercent,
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

  it("resumes from the stored audiobook position", () => {
    expect(
      getAudiobookResumeSeconds({
        position_seconds: 12.5,
        track_index: 0,
      }),
    ).toBe(12.5);
  });

  it("ignores unsupported audiobook progress positions", () => {
    expect(getAudiobookResumeSeconds(null)).toBeNull();
    expect(
      getAudiobookResumeSeconds({
        position_seconds: 12.5,
        track_index: 1,
      }),
    ).toBeNull();
    expect(
      getAudiobookResumeSeconds({
        position_seconds: -1,
        track_index: 0,
      }),
    ).toBeNull();
    expect(
      getAudiobookResumeSeconds({
        position_seconds: Number.NaN,
        track_index: 0,
      }),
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

  it("allows seek targets before duration is known and clamps once known", () => {
    expect(clampAudiobookSeekSeconds(15, 0)).toBe(15);
    expect(clampAudiobookSeekSeconds(15, undefined)).toBe(15);
    expect(clampAudiobookSeekSeconds(15, 10)).toBe(10);
    expect(clampAudiobookSeekSeconds(-5, 10)).toBe(0);
    expect(clampAudiobookSeekSeconds(Number.NaN, 10)).toBe(0);
  });

  it("clamps visible progress to a stable percentage", () => {
    expect(getAudiobookProgressPercent(15_000, 0)).toBe(0);
    expect(getAudiobookProgressPercent(15_000, 10_000)).toBe(100);
    expect(getAudiobookProgressPercent(-1, 10_000)).toBe(0);
    expect(getAudiobookProgressPercent(5_000, 10_000)).toBe(50);
  });

  it("keeps the mobile audiobook page on the dedicated progress endpoint", () => {
    const source = readFileSync(
      join(__dirname, "..", "..", "..", "app", "audiobook", "[bookId].tsx"),
      "utf8",
    );

    expect(source).toContain("audiobookApi.getProgress");
    expect(source).toContain("audiobookApi.putProgress");
    expect(source).not.toContain("contentProgressApi.getProgress");
    expect(source).not.toContain("contentProgressApi.putProgress");
  });

  it("does not rebuild the mobile player from live progress cache updates", () => {
    const source = readFileSync(
      join(__dirname, "..", "..", "..", "app", "audiobook", "[bookId].tsx"),
      "utf8",
    );
    const setupEffectMatch = source.match(
      /setup\(\)\.catch\([\s\S]*?\n\s*}, \[([^\]]*)\]\);/,
    );

    expect(setupEffectMatch?.[1]).not.toContain("progressQuery.data");
    expect(setupEffectMatch?.[1]).not.toContain("resumeSeconds");
    expect(source).toContain("progressDataRef.current = progressQuery.data");
    expect(source).toContain(
      "getAudiobookProgressPercent(positionMillis, durationMillis)",
    );
  });
});
