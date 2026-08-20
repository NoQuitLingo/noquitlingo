import { describe, expect, it } from "vitest";
import {
  applyLookupToStudySets,
  attachLookupId,
  filterOutMasteredLookupItems,
  removeKnownLookupItems,
  upsertLookupItem,
} from "./markerMode";

describe("upsertLookupItem", () => {
  it("appends a new lookup item to preserve insertion order", () => {
    const prev = [
      {
        key: "id:7",
        id: 7,
        text: "anchor",
        sentence: "Drop anchor.",
        sentenceIndex: 1,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T09:00:00.000Z",
        count: 1,
      },
    ];

    const next = upsertLookupItem(prev, {
      key: "epub:3:focus",
      text: "focus",
      sentence: "Stay focused.",
      sentenceIndex: 3,
      sourceId: "epub:book:1",
      createdAt: "2026-03-23T10:00:00.000Z",
    });

    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({
      key: "epub:3:focus",
      text: "focus",
      count: 1,
    });
  });

  it("increments existing item by id", () => {
    const prev = [
      {
        key: "id:11",
        id: 11,
        text: "focus",
        sentence: "Old sentence",
        sentenceIndex: 1,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T09:00:00.000Z",
        count: 1,
      },
    ];

    const next = upsertLookupItem(prev, {
      key: "id:11",
      id: 11,
      text: "focus",
      sentence: "New sentence",
      sentenceIndex: 2,
      sourceId: "epub:book:1",
      createdAt: "2026-03-23T10:00:00.000Z",
    });

    expect(next).toHaveLength(1);
    expect(next[0].count).toBe(2);
    expect(next[0].sentence).toBe("New sentence");
    expect(next[0].sentenceIndex).toBe(2);
    expect(next[0].createdAt).toBe("2026-03-23T09:00:00.000Z");
    expect(next[0].lastLookedUpAt).toBe("2026-03-23T10:00:00.000Z");
  });

  it("increments existing item by semantic identity when key differs", () => {
    const prev = [
      {
        key: "id:11",
        id: 11,
        text: "speculation mounted",
        sentence: "Speculation mounted on the outcome.",
        sentenceIndex: 4,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T09:00:00.000Z",
        count: 1,
      },
    ];

    const next = upsertLookupItem(prev, {
      key: "temp:epub:4:speculation mounted:123",
      text: "speculation mounted",
      sentence: "Speculation mounted on the outcome.",
      sentenceIndex: 4,
      sourceId: "epub:book:1",
      createdAt: "2026-03-23T10:00:00.000Z",
    });

    expect(next).toHaveLength(1);
    expect(next[0].id).toBe(11);
    expect(next[0].count).toBe(2);
    expect(next[0].createdAt).toBe("2026-03-23T09:00:00.000Z");
    expect(next[0].lastLookedUpAt).toBe("2026-03-23T10:00:00.000Z");
  });
});

describe("applyLookupToStudySets", () => {
  it("routes phrase lookup to phrase set", () => {
    const result = applyLookupToStudySets(
      new Set<string>(),
      new Set<string>(),
      "take into account",
    );

    expect(result.wordSet.size).toBe(0);
    expect(result.phraseSet.has("take into account")).toBe(true);
  });

  it("routes single-word lookup to word set", () => {
    const result = applyLookupToStudySets(
      new Set<string>(),
      new Set<string>(),
      "focus",
    );

    expect(result.wordSet.has("focus")).toBe(true);
    expect(result.phraseSet.size).toBe(0);
  });
});

describe("attachLookupId", () => {
  it("attaches server id to optimistic item without increasing count", () => {
    const prev = [
      {
        key: "temp:epub:3:focus",
        text: "focus",
        sentence: "Stay focused.",
        sentenceIndex: 3,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:00.000Z",
        count: 1,
      },
    ];

    const next = attachLookupId(prev, "temp:epub:3:focus", 42);

    expect(next[0].id).toBe(42);
    expect(next[0].key).toBe("id:42");
    expect(next[0].count).toBe(1);
  });

  it("keeps original list if optimistic item not found", () => {
    const prev = [
      {
        key: "epub:3:focus",
        text: "focus",
        sentence: "Stay focused.",
        sentenceIndex: 3,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:00.000Z",
        count: 1,
      },
    ];

    const next = attachLookupId(prev, "temp:missing", 99);
    expect(next).toEqual(prev);
  });

  it("merges optimistic item into existing id entry", () => {
    const prev = [
      {
        key: "id:42",
        id: 42,
        text: "speculation mounted",
        sentence: "Speculation mounted on the outcome.",
        sentenceIndex: 4,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:00.000Z",
        count: 1,
      },
      {
        key: "temp:epub:4:speculation mounted:987",
        text: "speculation mounted",
        sentence: "Speculation mounted on the outcome.",
        sentenceIndex: 4,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:01.000Z",
        count: 1,
      },
    ];

    const next = attachLookupId(
      prev,
      "temp:epub:4:speculation mounted:987",
      42,
    );

    expect(next).toHaveLength(1);
    expect(next[0].id).toBe(42);
    expect(next[0].key).toBe("id:42");
    expect(next[0].count).toBe(2);
  });
});

describe("removeKnownLookupItems", () => {
  it("removes all lookup entries matching marked-known text", () => {
    const prev = [
      {
        key: "id:100",
        id: 100,
        text: "speculation mounted",
        sentence: "Speculation mounted on the outcome.",
        sentenceIndex: 4,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:00.000Z",
        count: 2,
      },
      {
        key: "temp:epub:4:speculation mounted:987",
        text: "speculation mounted",
        sentence: "Speculation mounted on the outcome.",
        sentenceIndex: 4,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:01.000Z",
        count: 1,
      },
      {
        key: "id:12",
        id: 12,
        text: "divulge",
        sentence: "They refused to divulge details.",
        sentenceIndex: 8,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:02.000Z",
        count: 1,
      },
    ];

    const next = removeKnownLookupItems(prev, "Speculation Mounted");

    expect(next).toHaveLength(1);
    expect(next[0].text).toBe("divulge");
  });
});

describe("filterOutMasteredLookupItems", () => {
  it("hides mastered entries from lookup panel state", () => {
    const prev = [
      {
        key: "id:100",
        id: 100,
        text: "speculation mounted",
        sentence: "Speculation mounted on the outcome.",
        sentenceIndex: 4,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:00.000Z",
        count: 2,
        isMastered: true,
      },
      {
        key: "id:12",
        id: 12,
        text: "divulge",
        sentence: "They refused to divulge details.",
        sentenceIndex: 8,
        sourceId: "epub:book:1",
        createdAt: "2026-03-23T10:00:02.000Z",
        count: 1,
        isMastered: false,
      },
    ];

    const next = filterOutMasteredLookupItems(prev);
    expect(next).toHaveLength(1);
    expect(next[0].text).toBe("divulge");
  });
});
