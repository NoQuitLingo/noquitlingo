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

  it("keeps the mobile audiobook page on the durable progress service", () => {
    const pageSource = readFileSync(
      join(__dirname, "..", "..", "..", "app", "audiobook", "[bookId].tsx"),
      "utf8",
    );
    const serviceSource = readFileSync(
      join(__dirname, "..", "..", "services", "AudiobookProgressService.ts"),
      "utf8",
    );

    expect(pageSource).toContain("audiobookProgressQueryOptions");
    expect(pageSource).toContain("audiobookProgressService.resolveConflict");
    expect(serviceSource).toContain("audiobookApi.getProgress");
    expect(serviceSource).toContain("audiobookApi.putProgress");
    expect(pageSource).not.toContain("contentProgressApi");
  });

  it("keeps app-lived playback setup independent of live progress updates", () => {
    const source = readFileSync(
      join(__dirname, "..", "..", "..", "app", "audiobook", "[bookId].tsx"),
      "utf8",
    );
    const startCallback = source.match(
      /const startChapterPlayback = useCallback\([\s\S]*?\s*\[([^\]]*)\],\s*\);/,
    );

    expect(startCallback?.[1]).toBeDefined();
    expect(startCallback?.[1]).not.toContain("progressRecord");
    expect(source).toContain("audiobookPlaybackService.playBook");
    expect(source).toContain("initialResumeRef.current");
  });
});
