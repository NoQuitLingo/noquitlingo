import { describe, expect, it } from "vitest";
import type { VocabularyLookupLogItem } from "../../api/client";
import { mapVocabularyLookupLogsToItems } from "./lookupItems";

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
});
