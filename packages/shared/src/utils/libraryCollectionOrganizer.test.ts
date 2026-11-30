import { describe, expect, it } from "vitest";
import { createI18nRuntime } from "@lumoralingo/i18n";
import type {
  LibraryCollectionAIPendingPreviewResponse,
  LocalSourceLibrarySource,
} from "@lumoralingo/api";

import {
  supportsLibraryCollectionOrganizer,
  libraryCollectionOrganizerExamples,
  libraryCollectionOrganizerTitle,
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
  it.each(["reading", "visual-reading", "audiobook"] as const)(
    "supports only the matching built-in %s shelf",
    (sourceType) => {
      expect(
        supportsLibraryCollectionOrganizer(
          source({
            source_id: `builtin:${sourceType}:local`,
            source_type: sourceType,
          }),
        ),
      ).toBe(true);
      expect(
        supportsLibraryCollectionOrganizer(
          source({
            source_id: `remote:${sourceType}`,
            source_type: sourceType,
          }),
        ),
      ).toBe(false);
    },
  );

  it("rejects mismatched and unavailable shelves", () => {
    expect(supportsLibraryCollectionOrganizer(null)).toBe(false);
    expect(
      supportsLibraryCollectionOrganizer(source({ source_type: "audiobook" })),
    ).toBe(false);
    expect(
      supportsLibraryCollectionOrganizer(
        source({ source_id: "builtin:podcast:local", source_type: "podcast" }),
      ),
    ).toBe(false);
  });

  it("localizes shelf titles and supplies the appropriate examples", async () => {
    const i18n = await createI18nRuntime({ locale: "en-US" });
    expect(
      libraryCollectionOrganizerTitle(
        "visual-reading",
        "initial",
        i18n.t.bind(i18n),
      ),
    ).toBe("Comics: organize with AI");
    expect(
      libraryCollectionOrganizerTitle(
        "audiobook",
        "pending",
        i18n.t.bind(i18n),
      ),
    ).toBe("Audio: update collections");
    expect(
      libraryCollectionOrganizerExamples("visual-reading", i18n.t.bind(i18n))[0]
        .instruction,
    ).toContain("comics by series and genre");
    expect(
      libraryCollectionOrganizerExamples("audiobook", i18n.t.bind(i18n))[0]
        .instruction,
    ).toContain("audiobooks by author and topic");
    await i18n.changeLocale("zh-TW");
    expect(
      libraryCollectionOrganizerTitle(
        "visual-reading",
        "initial",
        i18n.t.bind(i18n),
      ),
    ).toContain("使用 AI 整理");
    await i18n.changeLocale("zh-CN");
    expect(
      libraryCollectionOrganizerTitle("reading", "pending", i18n.t.bind(i18n)),
    ).toBe("书籍: 更新分类");
  });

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
