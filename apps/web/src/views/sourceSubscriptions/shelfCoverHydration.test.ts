import { describe, expect, it } from "vitest";

import { needsShelfCoverHydration } from "./shelfCoverHydration";

describe("needsShelfCoverHydration", () => {
  it("hydrates when a partially cached shelf still has items without covers", () => {
    expect(
      needsShelfCoverHydration([
        { item_db_id: 1, cover_url: "/cached-cover.jpg" },
        { item_db_id: 2, cover_url: null },
      ]),
    ).toBe(true);
  });

  it("skips hydration only when every shelf item has a list cover", () => {
    expect(
      needsShelfCoverHydration([
        { item_db_id: 1, cover: { thumbnail_url: "/legacy-thumb.webp" } },
        { item_db_id: 2, cover: { thumbnail_url: "/thumb.webp" } },
      ]),
    ).toBe(false);
  });

  it("hydrates when only legacy cover urls are present without usable thumbnails", () => {
    expect(
      needsShelfCoverHydration([
        { item_db_id: 1, cover_url: "/legacy-cover.jpg" },
        { item_db_id: 2, cover_url: " /legacy-cover-2.jpg " },
      ]),
    ).toBe(true);
  });
});
