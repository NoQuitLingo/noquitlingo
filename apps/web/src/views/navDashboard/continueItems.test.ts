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

  it("maps PDF continue records without a duplicate mode badge", () => {
    const items = buildContinueItems([
      {
        id: "pdf:design-patterns",
        source_type: "pdf",
        content_id: "design-patterns",
        source_id: "pdf:design-patterns:0",
        mode: "visual_reading",
        title: "Design Patterns",
        subtitle: "Resume PDF - Page 10/395",
        cover_image_url: null,
        progress_percent: 3,
        native_progress_label: "Page 10/395",
        updated_at: "2026-05-05T09:30:00+00:00",
        path: "/pdf/design-patterns",
        source_collection_id: "visual-reading",
        source_card_id: "pdf:design-patterns:0",
      },
    ]);

    expect(items[0]).toMatchObject({
      type: "PDF",
      subtitle: "Page 10/395",
      path: "/pdf/design-patterns",
      sourceCollectionId: "visual-reading",
      sourceId: "pdf:design-patterns:0",
    });
    expect(items[0].modeBadge).toBeUndefined();
  });

  it("maps podcast playlist continue records to queue card signals", () => {
    const items = buildContinueItems([
      {
        id: "podcast:42",
        source_type: "podcast",
        content_id: "42",
        source_id: "podcast:7",
        mode: "podcast_normal",
        title: "Current Episode",
        subtitle: "Resume in Podcast",
        cover_image_url: null,
        progress_percent: 20,
        updated_at: "2026-05-05T09:30:00+00:00",
        path: "/podcast/feed/7?resume_episode=42&source_type=playlist&source_id=pl_deep&source_name=Deep%20Listening",
        source_collection_id: "podcast",
        source_card_id: "podcast:7",
        playback_mode: "playlist",
        playlist_id: "pl_deep",
        playlist_name: "Deep Listening",
        next_episode_id: 43,
        next_episode_title: "Next Episode",
      },
    ]);

    expect(items[0]).toMatchObject({
      modeBadge: "PLAYLIST",
      subtitle: "Next: Next Episode",
      actionText: "Continue playlist",
      path: "/podcast/feed/7?resume_episode=42&source_type=playlist&source_id=pl_deep&source_name=Deep%20Listening",
    });
  });

  it("maps podcast single continue records to single card signals", () => {
    const items = buildContinueItems([
      {
        id: "podcast:42",
        source_type: "podcast",
        content_id: "42",
        source_id: "podcast:7",
        mode: "podcast_normal",
        title: "Current Episode",
        subtitle: "Resume in Podcast",
        cover_image_url: null,
        progress_percent: 20,
        updated_at: "2026-05-05T09:30:00+00:00",
        path: "/podcast/feed/7?resume_episode=42",
        source_collection_id: "podcast",
        source_card_id: "podcast:7",
        playback_mode: "single",
      },
    ]);

    expect(items[0]).toMatchObject({
      modeBadge: "SINGLE",
      subtitle: "Resume in Podcast",
      actionText: "Continue podcast",
      path: "/podcast/feed/7?resume_episode=42",
    });
  });
});
