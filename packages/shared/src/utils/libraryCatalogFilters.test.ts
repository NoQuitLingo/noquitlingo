import { describe, expect, it } from "vitest";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";

import {
  buildLibraryCatalogCollectionOptions,
  libraryCatalogItemMatchesCollection,
  matchesLibraryCatalogSearch,
} from "./libraryCatalogFilters";

const source = {
  source_db_id: 2,
  source_id: "builtin:visual-reading:local",
  source_type: "visual-reading",
  title: "Comics",
  items: [],
  library_collections: [
    {
      collection_db_id: 2,
      collection_key: "system:unclassified",
      title: "Unclassified",
      item_count: 1,
      origin: "system",
      pinned_home: false,
      match_rules: { item_ids: ["comic-2"] },
    },
    {
      collection_db_id: 1,
      collection_key: "intent:science-fiction",
      title: "Science fiction",
      item_count: 2,
      origin: "intent_llm",
      pinned_home: false,
      match_rules: { item_ids: ["comic-1", "comic-3"] },
    },
    {
      collection_db_id: 3,
      collection_key: "intent:empty",
      title: "Empty",
      item_count: 0,
      origin: "intent_llm",
      pinned_home: false,
      match_rules: { item_ids: [] },
    },
  ],
} satisfies LocalSourceLibrarySource;

describe("library catalog filters", () => {
  it("builds non-empty options with Unclassified last", () => {
    const options = buildLibraryCatalogCollectionOptions(source);

    expect(options.map((option) => option.key)).toEqual([
      "intent:science-fiction",
      "system:unclassified",
    ]);
    expect(libraryCatalogItemMatchesCollection("comic-3", options[0])).toBe(
      true,
    );
    expect(libraryCatalogItemMatchesCollection("comic-2", options[0])).toBe(
      false,
    );
  });

  it("normalizes text and requires every query term across metadata fields", () => {
    const fields = ["ＴＯＫＹＯ Ghost", "Sean Murphy", "EPUB"];

    expect(
      matchesLibraryCatalogSearch({
        fields,
        locale: "en-US",
        query: "tokyo murphy",
      }),
    ).toBe(true);
    expect(
      matchesLibraryCatalogSearch({
        fields,
        locale: "en-US",
        query: "tokyo audio",
      }),
    ).toBe(false);
  });
});
