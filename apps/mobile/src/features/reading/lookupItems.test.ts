import { describe, expect, it } from "vitest";
import {
  attachLookupId,
  createReadingSentenceIndexResolver,
  filterOutMasteredLookupItems,
  getMasteredLookupTexts,
  getReadingLookupLogScope,
  mapReadingLookupLogsToItems,
  removeKnownLookupItems,
  shouldFetchNextLookupLogPage,
  type ReadingLookupLogItem,
  upsertLookupItem,
} from "./lookupItems";

const makeLog = (
  partial: Partial<ReadingLookupLogItem>,
): ReadingLookupLogItem => ({
  id: 1,
  word: "focus",
  source_type: "epub",
  source_id: "epub:book:1",
  context_sentence: "Stay focused.",
  created_at: "2026-04-21T10:00:00.000Z",
  is_mastered: false,
  ...partial,
});

describe("createReadingSentenceIndexResolver", () => {
  it("resolves sentences in constant time without treating duplicates as unique", () => {
    const resolver = createReadingSentenceIndexResolver([
      "First sentence.",
      "Repeated sentence.",
      "Repeated sentence.",
      "Case-sensitive sentence.",
    ]);

    expect(resolver.resolve(" First   sentence. ")).toBe(0);
    expect(resolver.findUnique("case-sensitive sentence.")).toBe(3);
    expect(resolver.resolve("Repeated sentence.")).toBe(1);
    expect(resolver.findUnique("Repeated sentence.")).toBeNull();
    expect(resolver.findUnique("Missing sentence.")).toBeNull();
  });
});

describe("mapReadingLookupLogsToItems", () => {
  it("uses artifact history only for versioned EPUB sources", () => {
    expect(getReadingLookupLogScope("epub:0123456789abcdef@u4:7")).toBe(
      "current_book",
    );
    expect(getReadingLookupLogScope("epub:0123456789abcdef:7")).toBe(
      "current_book",
    );
    expect(getReadingLookupLogScope("epub:book.epub:7")).toBe("unit");
    expect(getReadingLookupLogScope("epub:0123456789abcdef@u1:7")).toBe("unit");
    expect(getReadingLookupLogScope("plain_text:notes:0")).toBe("unit");
  });

  it("merges duplicate logs that point to the same semantic location", () => {
    const logs = [
      makeLog({
        id: 22,
        created_at: "2026-04-21T10:05:00.000Z",
      }),
      makeLog({
        id: 11,
        created_at: "2026-04-21T09:05:00.000Z",
      }),
    ];

    const items = mapReadingLookupLogsToItems(logs, () => 8, "epub:book:1");

    expect(items).toHaveLength(1);
    expect(items[0].count).toBe(2);
    expect(items[0].id).toBe(22);
    expect(items[0].sentenceIndex).toBe(8);
    expect(items[0].createdAt).toBe("2026-04-21T09:05:00.000Z");
    expect(items[0].lastLookedUpAt).toBe("2026-04-21T10:05:00.000Z");
  });

  it("uses the server aggregate count and first lookup time", () => {
    const items = mapReadingLookupLogsToItems(
      [
        makeLog({
          id: 23,
          created_at: "2026-04-21T10:10:00.000Z",
          lookup_count: 4,
          first_looked_up_at: "2026-04-21T09:00:00.000Z",
          last_looked_up_at: "2026-04-21T10:10:00.000Z",
        }),
      ],
      () => 8,
      "epub:book:1",
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 23,
      count: 4,
      createdAt: "2026-04-21T09:00:00.000Z",
      lastLookedUpAt: "2026-04-21T10:10:00.000Z",
    });
  });

  it("keeps earliest lookup first after deduping repeated clicks", () => {
    const logs = [
      makeLog({
        id: 50,
        word: "later",
        context_sentence: "Later sentence.",
        created_at: "2026-04-21T10:10:00.000Z",
      }),
      makeLog({
        id: 51,
        word: "earlier",
        context_sentence: "Earlier sentence.",
        created_at: "2026-04-21T10:00:00.000Z",
      }),
      makeLog({
        id: 52,
        word: "earlier",
        context_sentence: "Earlier sentence.",
        created_at: "2026-04-21T10:20:00.000Z",
      }),
    ];

    const items = mapReadingLookupLogsToItems(
      logs,
      (sentence) => (sentence === "Earlier sentence." ? 1 : 2),
      "epub:book:1",
    );

    expect(items.map((item) => item.text)).toEqual(["earlier", "later"]);
    expect(items[0].count).toBe(2);
    expect(items[0].createdAt).toBe("2026-04-21T10:00:00.000Z");
  });

  it("falls back to the current source id when a log source id is empty", () => {
    const logs = [
      makeLog({ id: 40, source_id: null, context_sentence: "Sentence A." }),
    ];

    const items = mapReadingLookupLogsToItems(logs, () => 2, "epub:book:9");

    expect(items).toHaveLength(1);
    expect(items[0].sourceId).toBe("epub:book:9");
  });

  it("keeps only prior-model lookups whose sentence uniquely exists in the current unit", () => {
    const logs = [
      makeLog({
        id: 61,
        source_id: "epub:0123456789abcdef@u3:2",
        context_sentence: "Sentence retained after migration.",
      }),
      makeLog({
        id: 62,
        source_id: "epub:0123456789abcdef@u3:3",
        context_sentence: "Sentence from another migrated unit.",
      }),
    ];

    const items = mapReadingLookupLogsToItems(
      logs,
      (sentence) =>
        sentence === "Sentence retained after migration." ? 4 : null,
      "epub:0123456789abcdef@u4:7",
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 61, sentenceIndex: 4 });
  });

  it("rejects matching sentences from sibling units in the current model", () => {
    const items = mapReadingLookupLogsToItems(
      [
        makeLog({
          id: 63,
          source_id: "epub:0123456789abcdef@u4:8",
          context_sentence: "A repeated chapter heading.",
        }),
      ],
      () => 2,
      "epub:0123456789abcdef@u4:7",
    );

    expect(items).toEqual([]);
  });

  it("rejects historical lookups when their sentence is ambiguous", () => {
    const items = mapReadingLookupLogsToItems(
      [
        makeLog({
          id: 64,
          source_id: "epub:0123456789abcdef@u3:2",
          context_sentence: "A repeated chapter heading.",
        }),
      ],
      () => null,
      "epub:0123456789abcdef@u4:7",
    );

    expect(items).toEqual([]);
  });

  it("rejects matching historical sentences from another EPUB artifact", () => {
    const items = mapReadingLookupLogsToItems(
      [
        makeLog({
          id: 65,
          source_id: "epub:fedcba9876543210@u3:2",
          context_sentence: "A repeated chapter heading.",
        }),
      ],
      () => 2,
      "epub:0123456789abcdef@u4:7",
    );

    expect(items).toEqual([]);
  });

  it("keeps an exact-source lookup when its sentence cannot be resolved", () => {
    const items = mapReadingLookupLogsToItems(
      [
        makeLog({
          id: 66,
          source_id: "epub:0123456789abcdef@u4:7",
          context_sentence: "Sentence no longer rendered.",
        }),
      ],
      () => null,
      "epub:0123456789abcdef@u4:7",
    );

    expect(items).toHaveLength(1);
    expect(items[0].sentenceIndex).toBe(0);
  });
});

describe("filterOutMasteredLookupItems", () => {
  it("removes mastered lookup entries from the drawer list", () => {
    const items = filterOutMasteredLookupItems(
      mapReadingLookupLogsToItems(
        [
          makeLog({ id: 1, word: "alpha", is_mastered: false }),
          makeLog({ id: 2, word: "beta", is_mastered: true }),
        ],
        () => 0,
        "epub:book:1",
      ),
    );

    expect(items.map((item) => item.text)).toEqual(["alpha"]);
  });
});

describe("getMasteredLookupTexts", () => {
  it("extracts normalized mastered lookup words for native known-word rendering", () => {
    const mastered = getMasteredLookupTexts([
      makeLog({ word: " Clarity ", is_mastered: true }),
      makeLog({ word: "big   deal", is_mastered: true }),
      makeLog({ word: "focus", is_mastered: false }),
    ]);

    expect(Array.from(mastered).sort()).toEqual(["big deal", "clarity"]);
  });
});

describe("shouldFetchNextLookupLogPage", () => {
  it("continues pagination only when the page is full", () => {
    expect(shouldFetchNextLookupLogPage(200, 200)).toBe(true);
    expect(shouldFetchNextLookupLogPage(199, 200)).toBe(false);
    expect(shouldFetchNextLookupLogPage(0, 200)).toBe(false);
  });
});

describe("removeKnownLookupItems", () => {
  it("removes lookup entries for a known word or collocation immediately", () => {
    const items = removeKnownLookupItems(
      [
        {
          key: "id:1",
          id: 1,
          text: "Clarity",
          sentence: "Clarity matters.",
          sentenceIndex: 0,
          sourceId: "epub:book:1",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
        {
          key: "id:2",
          id: 2,
          text: "big deal",
          sentence: "A big deal.",
          sentenceIndex: 1,
          sourceId: "epub:book:1",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
      ],
      " clarity ",
    );

    expect(items.map((item) => item.text)).toEqual(["big deal"]);
  });
});

describe("attachLookupId", () => {
  it("replaces an optimistic marker lookup key with the server log id", () => {
    const items = attachLookupId(
      [
        {
          key: "temp:one",
          text: "clarity",
          sentence: "Clarity matters.",
          sentenceIndex: 0,
          sourceId: "epub:book:1",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
      ],
      "temp:one",
      99,
    );

    expect(items[0]).toMatchObject({ key: "id:99", id: 99 });
  });
});

describe("upsertLookupItem", () => {
  it("adds a new optimistic lookup item for immediate reading highlights", () => {
    const items = upsertLookupItem([], {
      key: "temp:1",
      text: "clarity",
      sentence: "Focus on the big deal clarity.",
      sentenceIndex: 4,
      sourceId: "epub:book:1",
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      key: "temp:1",
      text: "clarity",
      sentenceIndex: 4,
      sourceId: "epub:book:1",
      count: 1,
    });
  });

  it("merges repeated clicks on the same semantic location and tracks the latest time", () => {
    const first = upsertLookupItem([], {
      key: "temp:1",
      text: "clarity",
      sentence: "Focus on the big deal clarity.",
      sentenceIndex: 4,
      sourceId: "epub:book:1",
      createdAt: "2026-04-21T09:00:00.000Z",
    });

    const second = upsertLookupItem(first, {
      key: "temp:2",
      text: "clarity",
      sentence: "Focus on the big deal clarity.",
      sentenceIndex: 4,
      sourceId: "epub:book:1",
      createdAt: "2026-04-21T10:00:00.000Z",
    });

    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({
      count: 2,
      createdAt: "2026-04-21T09:00:00.000Z",
      lastLookedUpAt: "2026-04-21T10:00:00.000Z",
    });
  });
});
