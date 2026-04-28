import { describe, expect, it } from "vitest";

import { mergeShelfItemsWithCoverHydration } from "./sourceShelfCovers";

describe("mergeShelfItemsWithCoverHydration", () => {
  it("fills lightweight shelf items with covers from the hydrated response", () => {
    expect(
      mergeShelfItemsWithCoverHydration(
        [
          { item_db_id: 1, title: "One", cover_url: null },
          { item_db_id: 2, title: "Two", cover_url: "/existing.jpg" },
          { item_db_id: 3, title: "Three", cover_url: null },
        ],
        [
          { item_db_id: 1, cover_url: "/hydrated-one.jpg" },
          { item_db_id: 2, cover_url: "/hydrated-two.jpg" },
          { item_db_id: 3, cover_url: "   " },
        ],
      ),
    ).toEqual([
      { item_db_id: 1, title: "One", cover_url: "/hydrated-one.jpg" },
      { item_db_id: 2, title: "Two", cover_url: "/existing.jpg" },
      { item_db_id: 3, title: "Three", cover_url: null },
    ]);
  });
});
