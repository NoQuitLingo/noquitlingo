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

  it("hydrates structured cover resources without overwriting existing thumbnails", () => {
    expect(
      mergeShelfItemsWithCoverHydration(
        [
          { item_db_id: 1, title: "One", cover_url: null, cover: null },
          {
            item_db_id: 2,
            title: "Two",
            cover_url: "/existing.jpg",
            cover: { thumbnail_url: "/existing-thumb.webp" },
          },
        ],
        [
          {
            item_db_id: 1,
            cover_url: "/hydrated-one.jpg",
            cover: { thumbnail_url: "/hydrated-one-thumb.webp" },
          },
          {
            item_db_id: 2,
            cover_url: "/hydrated-two.jpg",
            cover: { thumbnail_url: "/hydrated-two-thumb.webp" },
          },
        ],
      ),
    ).toEqual([
      {
        item_db_id: 1,
        title: "One",
        cover_url: "/hydrated-one.jpg",
        cover: { thumbnail_url: "/hydrated-one-thumb.webp" },
      },
      {
        item_db_id: 2,
        title: "Two",
        cover_url: "/existing.jpg",
        cover: { thumbnail_url: "/existing-thumb.webp" },
      },
    ]);
  });
});
