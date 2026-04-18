import { describe, expect, it } from "vitest";

import {
  buildUnclearMarkKey,
  incrementUnclearMarkJumpCount,
  mergeUnclearMark,
  sortUnclearMarks,
} from "./unclearMarks";

describe("buildUnclearMarkKey", () => {
  it("keeps distinct marks inside the same long sentence", () => {
    expect(
      buildUnclearMarkKey({
        sentenceIndex: 12,
        markedAtTime: 45.2,
      }),
    ).not.toBe(
      buildUnclearMarkKey({
        sentenceIndex: 12,
        markedAtTime: 68.4,
      }),
    );
  });

  it("reuses the same key when repeated marks land in the same time bucket", () => {
    expect(
      buildUnclearMarkKey({
        sentenceIndex: 12,
        markedAtTime: 45.24,
      }),
    ).toBe(
      buildUnclearMarkKey({
        sentenceIndex: 12,
        markedAtTime: 45.25,
      }),
    );
  });
});

describe("mergeUnclearMark", () => {
  it("adds a new unclear mark at the front", () => {
    const next = mergeUnclearMark([], {
      key: "segment:12",
      sentence: "A hard sentence.",
      sentenceIndex: 12,
      sourceId: "podcast:22879",
      startTime: 45.5,
      endTime: 49.1,
      markCount: 1,
      jumpCount: 0,
      lastMarkedAt: "2026-03-22T09:00:00.000Z",
      autoReplayCountUsed: 2,
    });

    expect(next).toHaveLength(1);
    expect(next[0].key).toBe("segment:12");
  });

  it("deduplicates by key and increments mark count", () => {
    const base = [
      {
        key: "segment:12",
        sentence: "A hard sentence.",
        sentenceIndex: 12,
        sourceId: "podcast:22879",
        startTime: 45.5,
        endTime: 49.1,
        markCount: 1,
        jumpCount: 0,
        lastMarkedAt: "2026-03-22T09:00:00.000Z",
        autoReplayCountUsed: 2,
      },
    ];

    const next = mergeUnclearMark(base, {
      key: "segment:12",
      sentence: "A hard sentence.",
      sentenceIndex: 12,
      sourceId: "podcast:22879",
      startTime: 45.5,
      endTime: 49.1,
      markCount: 1,
      jumpCount: 0,
      lastMarkedAt: "2026-03-22T09:00:01.000Z",
      autoReplayCountUsed: 3,
    });

    expect(next).toHaveLength(1);
    expect(next[0].markCount).toBe(2);
    expect(next[0].autoReplayCountUsed).toBe(3);
  });
});

describe("incrementUnclearMarkJumpCount", () => {
  it("increments jump count for the matching unclear mark only", () => {
    const next = incrementUnclearMarkJumpCount(
      [
        {
          key: "segment:12",
          sentence: "A hard sentence.",
          sentenceIndex: 12,
          sourceId: "podcast:22879",
          startTime: 45.5,
          endTime: 49.1,
          markCount: 2,
          jumpCount: 3,
          lastMarkedAt: "2026-03-22T09:00:00.000Z",
          autoReplayCountUsed: 2,
        },
        {
          key: "segment:13",
          sentence: "Another sentence.",
          sentenceIndex: 13,
          sourceId: "podcast:22879",
          startTime: 49.2,
          endTime: 52.4,
          markCount: 1,
          jumpCount: 1,
          lastMarkedAt: "2026-03-22T09:00:01.000Z",
          autoReplayCountUsed: 2,
        },
      ],
      "segment:12",
    );

    expect(next[0].jumpCount).toBe(4);
    expect(next[1].jumpCount).toBe(1);
  });
});

describe("sortUnclearMarks", () => {
  it("sorts by timeline order descending (latest first)", () => {
    const sorted = sortUnclearMarks([
      {
        key: "segment:1",
        sentence: "A",
        sentenceIndex: 1,
        sourceId: "podcast:22879",
        startTime: 1,
        endTime: 2,
        markCount: 2,
        jumpCount: 0,
        lastMarkedAt: "2026-03-22T09:00:00.000Z",
        autoReplayCountUsed: 2,
      },
      {
        key: "segment:2",
        sentence: "B",
        sentenceIndex: 2,
        sourceId: "podcast:22879",
        startTime: 3,
        endTime: 4,
        markCount: 3,
        jumpCount: 4,
        lastMarkedAt: "2026-03-22T08:00:00.000Z",
        autoReplayCountUsed: 2,
      },
      {
        key: "segment:3",
        sentence: "C",
        sentenceIndex: 3,
        sourceId: "podcast:22879",
        startTime: 5,
        endTime: 6,
        markCount: 2,
        jumpCount: 1,
        lastMarkedAt: "2026-03-22T10:00:00.000Z",
        autoReplayCountUsed: 2,
      },
    ]);

    expect(sorted.map((mark) => mark.key)).toEqual([
      "segment:3",
      "segment:2",
      "segment:1",
    ]);
  });
});
