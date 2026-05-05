import { describe, expect, it } from "vitest";

import { buildContinueItems } from "./continueItems";

describe("buildContinueItems", () => {
  it("maps comic continue records to Visual Reading cards with native progress", () => {
    const items = buildContinueItems([
      {
        id: "comic:comic-id",
        source_type: "comic",
        content_id: "comic-id",
        source_id: "comic:comic-id:0",
        mode: "visual_reading",
        title: "Sample Comic",
        subtitle: "Resume Visual Reading - Page 12/184",
        cover_image_url: null,
        progress_percent: 7,
        native_progress_label: "Page 12/184",
        updated_at: "2026-05-05T09:30:00+00:00",
        path: "/comic/comic-id",
        source_collection_id: "visual-reading",
        source_card_id: "comic:comic-id",
      },
    ]);

    expect(items[0]).toMatchObject({
      id: "comic:comic-id",
      title: "Sample Comic",
      type: "Visual Reading",
      subtitle: "Page 12/184",
      modeBadge: "Comic",
      progress: 7,
      actionText: "Continue",
      path: "/comic/comic-id",
      sourceCollectionId: "visual-reading",
      sourceId: "comic:comic-id",
    });
  });
});
