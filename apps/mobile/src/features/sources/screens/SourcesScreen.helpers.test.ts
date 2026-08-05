import { describe, expect, it, vi } from "vitest";
import type { SourceShelfItem } from "@lumoralingo/api";

import {
  type LibraryCollectionOption,
  libraryCollectionMatchesItem,
} from "./SourcesScreen.helpers";

vi.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Headphones: () => null,
  Images: () => null,
}));

const item = (overrides: Partial<SourceShelfItem> = {}): SourceShelfItem => ({
  item_db_id: 1,
  item_id: "book-stable-id",
  title: "Book",
  item_type: "book",
  mode_capabilities: { reading: "native" },
  ...overrides,
});

const option = (
  matchRules: LibraryCollectionOption["matchRules"],
): LibraryCollectionOption => ({
  count: 1,
  key: "intent:technology",
  label: "Technology",
  matchRules,
});

describe("libraryCollectionMatchesItem", () => {
  it("prefers stable item IDs for AI collection membership", () => {
    expect(
      libraryCollectionMatchesItem(
        item({ library_folder: { folder_key: "Local/Elsewhere" } }),
        option({
          folder_keys: ["Local/Technology"],
          item_ids: ["book-stable-id"],
        }),
      ),
    ).toBe(true);
  });

  it("keeps folder matching for non-AI collections", () => {
    expect(
      libraryCollectionMatchesItem(
        item({
          item_id: "folder-book",
          library_folder: { folder_key: "Local/English/Beginner" },
        }),
        option({ folder_prefixes: ["Local/English"] }),
      ),
    ).toBe(true);
  });
});
