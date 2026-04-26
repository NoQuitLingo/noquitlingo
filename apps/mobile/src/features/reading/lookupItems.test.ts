import { describe, expect, it } from "vitest";
import {
  attachLookupId,
  filterOutMasteredLookupItems,
  getMasteredLookupTexts,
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

describe("mapReadingLookupLogsToItems", () => {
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

  it("merges repeated clicks on the same semantic location instead of duplicating rows", () => {
    const first = upsertLookupItem([], {
      key: "temp:1",
      text: "clarity",
      sentence: "Focus on the big deal clarity.",
      sentenceIndex: 4,
      sourceId: "epub:book:1",
    });

    const second = upsertLookupItem(first, {
      key: "temp:2",
      text: "clarity",
      sentence: "Focus on the big deal clarity.",
      sentenceIndex: 4,
      sourceId: "epub:book:1",
    });

    expect(second).toHaveLength(1);
    expect(second[0].count).toBe(2);
  });
});
