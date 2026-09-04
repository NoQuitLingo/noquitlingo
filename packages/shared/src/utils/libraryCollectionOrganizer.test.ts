import { describe, expect, it } from "vitest";
import type {
  LibraryCollectionAIPendingPreviewResponse,
  LocalSourceLibrarySource,
} from "@lumoralingo/api";

import {
  hasConfirmedIntentScheme,
  itemCountForSource,
  pendingItemCount,
  pendingItemIdsFromPreview,
} from "./libraryCollectionOrganizer";

const source = (overrides: Partial<LocalSourceLibrarySource> = {}) =>
  ({
    source_db_id: 1,
    source_id: "builtin:reading:local",
    source_type: "reading",
    title: "Books",
    items: [],
    ...overrides,
  }) satisfies LocalSourceLibrarySource;

describe("library collection organizer state", () => {
  it("recognizes confirmed intent schemes and manual pending work", () => {
    const value = source({
      item_count: 12,
      library_collections: [
        {
          collection_db_id: 10,
          collection_key: "intent:technology",
          title: "Technology",
          item_count: 8,
          origin: "intent_llm",
          pinned_home: false,
          match_rules: { item_ids: [] },
        },
      ],
      classification_status: {
        status: "awaiting_manual",
        pending_item_count: 4,
      },
    });

    expect(itemCountForSource(value)).toBe(12);
    expect(hasConfirmedIntentScheme(value)).toBe(true);
    expect(pendingItemCount(value)).toBe(4);
  });

  it("collects every pending decision exactly once in stable order", () => {
    const preview = {
      schema_version: "1.0",
      source_id: "builtin:reading:local",
      instruction: "Group by topic",
      inventory_fingerprint: "inventory",
      collection_fingerprint: "collections",
      pending_item_count: 3,
      quality: {
        status: "verified",
        checked_item_count: 3,
        fallback_item_count: 0,
        fallback_item_ids: [],
        warnings: [],
      },
      existing_collections: [
        {
          collection_key: "intent:technology",
          title: "Technology",
          item_ids: ["book-b", "book-a"],
          item_count: 2,
          items: [],
        },
      ],
      proposed_collections: [
        {
          candidate_key: "candidate:fiction",
          title: "Fiction",
          summary: "Fiction books",
          item_ids: ["book-c", "book-b"],
          item_count: 2,
          items: [],
        },
      ],
      unclassified_items: [{ item_id: "book-d", title: "Book D" }],
    } satisfies LibraryCollectionAIPendingPreviewResponse;

    expect(pendingItemIdsFromPreview(preview)).toEqual([
      "book-a",
      "book-b",
      "book-c",
      "book-d",
    ]);
  });
});
