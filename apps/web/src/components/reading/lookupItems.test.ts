import { describe, expect, it } from "vitest";
import type { VocabularyLookupLogItem } from "../../api/client";
import {
  getReadingLookupLogScope,
  mapVocabularyLookupLogsToItems,
  mergeReadingLookupItems,
} from "./lookupItems";

const makeLog = (
  partial: Partial<VocabularyLookupLogItem>,
): VocabularyLookupLogItem => ({
  id: 1,
  word: "focus",
  source_type: "epub",
  source_id: "epub:book:1",
  context_sentence: "Stay focused.",
  created_at: "2026-04-01T10:00:00.000Z",
  is_mastered: false,
  ...partial,
});

describe("mapVocabularyLookupLogsToItems", () => {
  it("uses artifact history only for EPUB sources", () => {
    expect(getReadingLookupLogScope("epub:0123456789abcdef@u4:7")).toBe(
      "current_book",
    );
    expect(getReadingLookupLogScope("epub:book.epub:7")).toBe("unit");
    expect(getReadingLookupLogScope("epub:0123456789abcdef@u1:7")).toBe("unit");
    expect(getReadingLookupLogScope("plain_text:notes:0")).toBe("unit");
    expect(getReadingLookupLogScope("pdf:document:0")).toBe("unit");
  });

  it("merges duplicate logs that point to the same semantic location", () => {
    const logs = [
      makeLog({
        id: 22,
        created_at: "2026-04-01T10:05:00.000Z",
      }),
      makeLog({
        id: 11,
        created_at: "2026-04-01T09:05:00.000Z",
      }),
    ];

    const items = mapVocabularyLookupLogsToItems(logs, () => 8, "epub:book:1");

    expect(items).toHaveLength(1);
    expect(items[0].count).toBe(2);
    expect(items[0].id).toBe(22);
    expect(items[0].sentenceIndex).toBe(8);
    expect(items[0].createdAt).toBe("2026-04-01T09:05:00.000Z");
    expect(items[0].lastLookedUpAt).toBe("2026-04-01T10:05:00.000Z");
  });

  it("uses the server aggregate count and first lookup time", () => {
    const items = mapVocabularyLookupLogsToItems(
      [
        makeLog({
          id: 23,
          created_at: "2026-04-01T10:10:00.000Z",
          lookup_count: 4,
          first_looked_up_at: "2026-04-01T09:00:00.000Z",
          last_looked_up_at: "2026-04-01T10:10:00.000Z",
        }),
      ],
      () => 8,
      "epub:book:1",
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 23,
      count: 4,
      createdAt: "2026-04-01T09:00:00.000Z",
      lastLookedUpAt: "2026-04-01T10:10:00.000Z",
    });
  });

  it("keeps earliest lookup first after deduping repeated clicks", () => {
    const logs = [
      makeLog({
        id: 50,
        word: "later",
        context_sentence: "Later sentence.",
        created_at: "2026-04-01T10:10:00.000Z",
      }),
      makeLog({
        id: 51,
        word: "earlier",
        context_sentence: "Earlier sentence.",
        created_at: "2026-04-01T10:00:00.000Z",
      }),
      makeLog({
        id: 52,
        word: "earlier",
        context_sentence: "Earlier sentence.",
        created_at: "2026-04-01T10:20:00.000Z",
      }),
    ];

    const items = mapVocabularyLookupLogsToItems(
      logs,
      (sentence) => (sentence === "Earlier sentence." ? 1 : 2),
      "epub:book:1",
    );

    expect(items.map((item) => item.text)).toEqual(["earlier", "later"]);
    expect(items[0].count).toBe(2);
    expect(items[0].createdAt).toBe("2026-04-01T10:00:00.000Z");
  });

  it("keeps separate cards when sentence index differs", () => {
    const logs = [
      makeLog({ id: 31, context_sentence: "Sentence A." }),
      makeLog({ id: 32, context_sentence: "Sentence B." }),
    ];

    const items = mapVocabularyLookupLogsToItems(
      logs,
      (sentence) => (sentence === "Sentence A." ? 3 : 12),
      "epub:book:1",
    );

    expect(items).toHaveLength(2);
    expect(
      items.map((item) => item.sentenceIndex).sort((a, b) => a - b),
    ).toEqual([3, 12]);
  });

  it("falls back to current source id when log source id is empty", () => {
    const logs = [
      makeLog({ id: 40, source_id: null, context_sentence: "Sentence A." }),
    ];

    const items = mapVocabularyLookupLogsToItems(logs, () => 2, "epub:book:9");

    expect(items).toHaveLength(1);
    expect(items[0].sourceId).toBe("epub:book:9");
  });

  it("keeps only prior-model lookups whose sentence exists in the current unit", () => {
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

    const items = mapVocabularyLookupLogsToItems(
      logs,
      (sentence) =>
        sentence === "Sentence retained after migration." ? 4 : null,
      "epub:0123456789abcdef@u4:7",
    );

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(61);
    expect(items[0].sentenceIndex).toBe(4);
  });

  it("rejects matching sentences from sibling units in the current model", () => {
    const items = mapVocabularyLookupLogsToItems(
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

  it("rejects matching historical sentences from another artifact", () => {
    const items = mapVocabularyLookupLogsToItems(
      [
        makeLog({
          id: 64,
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
    const items = mapVocabularyLookupLogsToItems(
      [
        makeLog({
          id: 65,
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

  it("merges paged lookup aggregates without losing counts or oldest time", () => {
    const current = mapVocabularyLookupLogsToItems(
      [
        makeLog({
          id: 71,
          created_at: "2026-07-02T10:00:00Z",
          context_sentence: "Repeated lookup.",
        }),
      ],
      () => 3,
      "epub:book:1",
    );
    const incoming = mapVocabularyLookupLogsToItems(
      [
        makeLog({
          id: 70,
          created_at: "2026-07-01T10:00:00Z",
          context_sentence: "Repeated lookup.",
        }),
        makeLog({
          id: 69,
          created_at: "2026-06-30T10:00:00Z",
          context_sentence: "Repeated lookup.",
        }),
      ],
      () => 3,
      "epub:book:1",
    );

    const merged = mergeReadingLookupItems(current, incoming);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: 71,
      count: 3,
      createdAt: "2026-06-30T10:00:00Z",
      lastLookedUpAt: "2026-07-02T10:00:00Z",
    });
  });

  it("keeps unresolved contexts separate while merging pages", () => {
    const current = mapVocabularyLookupLogsToItems(
      [
        makeLog({
          id: 81,
          context_sentence: "First unresolved context.",
        }),
      ],
      () => null,
      "epub:book:1",
    );
    const incoming = mapVocabularyLookupLogsToItems(
      [
        makeLog({
          id: 82,
          context_sentence: "Second unresolved context.",
        }),
      ],
      () => null,
      "epub:book:1",
    );

    expect(mergeReadingLookupItems(current, incoming)).toHaveLength(2);
  });
});
