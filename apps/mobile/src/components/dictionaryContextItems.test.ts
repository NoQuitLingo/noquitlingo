import { describe, expect, it } from "vitest";

import {
  emphasizeVocabularyTermInMarkdown,
  groupVocabularyUsagesBySource,
} from "./dictionaryContextItems";

describe("emphasizeVocabularyTermInMarkdown", () => {
  it("strongly emphasizes the selected word without matching a longer word", () => {
    expect(
      emphasizeVocabularyTermInMarkdown(
        "Tenacious readers stay tenaciously focused.",
        "tenacious",
      ),
    ).toBe("**Tenacious** readers stay tenaciously focused.");
  });

  it("strongly emphasizes a selected collocation", () => {
    expect(
      emphasizeVocabularyTermInMarkdown(
        "Please take care when crossing the road.",
        "take care",
      ),
    ).toBe("Please **take care** when crossing the road.");
  });

  it("matches a selected phrase across equivalent Unicode whitespace", () => {
    expect(
      emphasizeVocabularyTermInMarkdown(
        "Please take\u00a0care when crossing the road.",
        "take care",
      ),
    ).toBe("Please **take\u00a0care** when crossing the road.");
  });

  it("matches canonical apostrophes against typographic sentence text", () => {
    expect(
      emphasizeVocabularyTermInMarkdown(
        "You don’t have to decide today.",
        "don't have to",
      ),
    ).toBe("You **don’t have to** decide today.");
  });
});

describe("groupVocabularyUsagesBySource", () => {
  it("groups usages by source so mobile can show web-aligned usage buckets", () => {
    const groups = groupVocabularyUsagesBySource([
      {
        source_type: "epub",
        source_id: "epub:book:1",
        source_title: "Book One",
        context_sentence: "Clarity matters.",
        created_at: "2026-04-21T10:00:00.000Z",
        word: "clarity",
      },
      {
        source_type: "epub",
        source_id: "epub:book:1",
        source_title: "Book One",
        context_sentence: "More clarity helps.",
        created_at: "2026-04-22T10:00:00.000Z",
        word: "clarity",
      },
      {
        source_type: "podcast",
        source_id: "episode:9",
        source_label: "Podcast Episode",
        context_sentence: "Clarity in speech.",
        created_at: "2026-04-20T10:00:00.000Z",
        word: "clarity",
      },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      sourceLabel: "Book One",
      sourceType: "epub",
      createdAt: "2026-04-22T10:00:00.000Z",
    });
    expect(groups[0].items.map((item) => item.context_sentence)).toEqual([
      "Clarity matters.",
      "More clarity helps.",
    ]);
    expect(groups[1].sourceLabel).toBe("Podcast Episode");
  });
});
