import type { I18nRuntime, LocaleFormatter } from "@noquitlingo/i18n";
import { createTestI18nRuntime } from "@noquitlingo/i18n/testing";
import { beforeAll, describe, expect, it } from "vitest";

import {
  buildContinueItems as buildContinueItemsBase,
  groupContinueItems as groupContinueItemsBase,
} from "./continueItems";

let runtime: I18nRuntime;
const t: I18nRuntime["t"] = (id, values) => runtime.t(id, values);
const formatNumber: LocaleFormatter["formatNumber"] = (value, options) =>
  runtime.formatter.formatNumber(value, options);

beforeAll(async () => {
  runtime = await createTestI18nRuntime("en-US");
});

const localization = { formatNumber, t };
const buildContinueItems = (
  records: Parameters<typeof buildContinueItemsBase>[0],
) => buildContinueItemsBase(records, localization);
const groupContinueItems = (
  records: Parameters<typeof groupContinueItemsBase>[0],
) => groupContinueItemsBase(records, localization);

describe("groupContinueItems", () => {
  it("groups EPUB items by source_card_id and mode, preserving newest-first order", () => {
    const records = [
      {
        id: "epub:book:ch3",
        source_type: "epub" as const,
        content_id: "book",
        source_id: "epub:book@u5:2",
        source_card_id: "epub:book",
        mode: "reading" as const,
        title: "Book Chapter 3",
        subtitle: "Resume reading",
        cover_image_url: null,
        progress_percent: 50,
        updated_at: "2026-07-29T10:00:00Z",
        path: "/reading?book_id=book&unit_id=2",
        source_collection_id: "reading" as const,
      },
      {
        id: "epub:book:ch4",
        source_type: "epub" as const,
        content_id: "book",
        source_id: "epub:book@u5:3",
        source_card_id: "epub:book",
        mode: "reading" as const,
        title: "Book Chapter 4",
        subtitle: "Resume reading",
        cover_image_url: null,
        progress_percent: 30,
        updated_at: "2026-07-29T11:00:00Z",
        path: "/reading?book_id=book&unit_id=3",
        source_collection_id: "reading" as const,
      },
    ];

    const grouped = groupContinueItems(records);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({
      stackCount: 2,
      stackedItems: expect.arrayContaining([
        expect.objectContaining({ id: "epub:book:ch4" }),
        expect.objectContaining({ id: "epub:book:ch3" }),
      ]),
    });
    // newest first in stack
    expect(grouped[0].stackedItems?.[0]?.id).toBe("epub:book:ch4");
  });

  it("separates items with different modes even for the same EPUB", () => {
    const records = [
      {
        id: "epub:book:reading",
        source_type: "epub" as const,
        content_id: "book",
        source_id: "epub:book@u5:2",
        source_card_id: "epub:book",
        mode: "reading" as const,
        title: "Book Reading",
        subtitle: "Resume",
        path: "/reading?book_id=book",
        source_collection_id: "reading" as const,
      },
      {
        id: "epub:book:sentence",
        source_type: "epub" as const,
        content_id: "book",
        source_id: "epub:book@u5:2",
        source_card_id: "epub:book",
        mode: "sentence_study" as const,
        title: "Book Sentence Study",
        subtitle: "Resume",
        path: "/sentence-study?book_id=book",
        source_collection_id: "reading" as const,
      },
    ];

    const grouped = groupContinueItems(records);
    expect(grouped).toHaveLength(2);
  });

  it("does not group non-EPUB items", () => {
    const records = [
      {
        id: "podcast:feed1",
        source_type: "podcast" as const,
        content_id: "feed1",
        source_card_id: "podcast:feed1",
        mode: "podcast_normal" as const,
        title: "Podcast Episode 1",
        subtitle: "Resume",
        path: "/podcast/feed/1",
        source_collection_id: "podcast" as const,
      },
      {
        id: "podcast:feed2",
        source_type: "podcast" as const,
        content_id: "feed2",
        source_card_id: "podcast:feed2",
        mode: "podcast_normal" as const,
        title: "Podcast Episode 2",
        subtitle: "Resume",
        path: "/podcast/feed/2",
        source_collection_id: "podcast" as const,
      },
    ];

    const grouped = groupContinueItems(records);
    expect(grouped).toHaveLength(2);
    grouped.forEach((item) => {
      expect(item.stackedItems).toBeUndefined();
      expect(item.stackCount).toBeUndefined();
    });
  });

  it("preserves primary item with newest progress and path", () => {
    const records = [
      {
        id: "epub:book:ch2",
        source_type: "epub" as const,
        content_id: "book",
        source_id: "epub:book@u5:1",
        source_card_id: "epub:book",
        mode: "reading" as const,
        title: "Book Chapter 2",
        cover_image_url: "http://example.com/img2.jpg",
        progress_percent: 20,
        updated_at: "2026-07-29T09:00:00Z",
        path: "/reading?book_id=book&unit_id=1",
        source_collection_id: "reading" as const,
      },
      {
        id: "epub:book:ch3",
        source_type: "epub" as const,
        content_id: "book",
        source_id: "epub:book@u5:2",
        source_card_id: "epub:book",
        mode: "reading" as const,
        title: "Book Chapter 3",
        cover_image_url: "http://example.com/img3.jpg",
        progress_percent: 50,
        updated_at: "2026-07-29T10:00:00Z",
        path: "/reading?book_id=book&unit_id=2",
        source_collection_id: "reading" as const,
      },
    ];

    const grouped = groupContinueItems(records);
    const primary = grouped[0];
    // Primary is the newest item
    expect(primary.id).toBe("epub:book:ch3");
    expect(primary.path).toBe("/reading?book_id=book&unit_id=2");
    expect(primary.progress).toBe(50);
  });
});

describe("buildContinueItems", () => {
  it("keeps a completed-to-next EPUB handoff atomic and actionable", () => {
    const items = groupContinueItems([
      {
        id: "epub:book:chapter-2:next",
        source_type: "epub",
        content_id: "book",
        source_id: "epub:book:1",
        source_card_id: "epub:book",
        mode: "reading",
        title: "A Test Book",
        subtitle: "Next in Reading - Chapter 2",
        progress_percent: 0,
        updated_at: "2026-08-15T12:00:00Z",
        path: "/reading?source_id=epub%3Abook%3A1",
        source_collection_id: "reading",
        next_chapter_handoff: {
          kind: "completed_to_next",
          completed_source_id: "epub:book:0",
          completed_unit_index: 0,
          completed_chapter_title: "Arrival",
          completed_subtitle: "Completed - Chapter 1: Arrival",
        },
      },
    ]);

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      path: "/reading?source_id=epub%3Abook%3A1",
      subtitle: "Next in Reading - Chapter 2",
      progress: 0,
      chapterBadge: "Ch 2",
      stackCount: 2,
      stackTransition: "completed_to_next",
      stackedItems: [
        expect.objectContaining({
          subtitle: "Completed - Chapter 1: Arrival",
          chapterBadge: "Ch 1",
          progress: 100,
        }),
        expect.objectContaining({
          subtitle: "Next in Reading - Chapter 2",
          chapterBadge: "Ch 2",
          progress: 0,
        }),
      ],
    });
  });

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
        source_collection_id: "reading",
        source_card_id: "pdf:design-patterns:0",
      },
    ]);

    expect(items[0]).toMatchObject({
      type: "PDF",
      subtitle: "Page 10/395",
      path: "/pdf/design-patterns",
      sourceCollectionId: "reading",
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
