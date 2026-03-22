import { describe, expect, it } from "vitest";

import { mergeUnclearMark, sortUnclearMarks } from "./unclearMarks";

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
      lastMarkedAt: "2026-03-22T09:00:01.000Z",
      autoReplayCountUsed: 3,
    });

    expect(next).toHaveLength(1);
    expect(next[0].markCount).toBe(2);
    expect(next[0].autoReplayCountUsed).toBe(3);
  });
});

describe("sortUnclearMarks", () => {
  it("sorts by mark count desc then last marked time desc", () => {
    const sorted = sortUnclearMarks([
      {
        key: "segment:1",
        sentence: "A",
        sentenceIndex: 1,
        sourceId: "podcast:22879",
        startTime: 1,
        endTime: 2,
        markCount: 2,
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
        lastMarkedAt: "2026-03-22T10:00:00.000Z",
        autoReplayCountUsed: 2,
      },
    ]);

    expect(sorted.map((mark) => mark.key)).toEqual([
      "segment:2",
      "segment:3",
      "segment:1",
    ]);
  });
});
