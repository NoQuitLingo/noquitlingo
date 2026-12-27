import type { I18nRuntime, LocaleFormatter } from "@noquitlingo/i18n";
import { createTestI18nRuntime } from "@noquitlingo/i18n/testing";
import { beforeAll, describe, expect, it } from "vitest";

import {
  buildComicSourceCards as buildComicSourceCardsBase,
  buildReadingSourceCards as buildReadingSourceCardsBase,
  buildSourceSummaryPreviewSources as buildSourceSummaryPreviewSourcesBase,
} from "./sourceCards";

let runtime: I18nRuntime;
const t: I18nRuntime["t"] = (id, values) => runtime.t(id, values);
const formatNumber: LocaleFormatter["formatNumber"] = (value, options) =>
  runtime.formatter.formatNumber(value, options);
const localization = { formatNumber, t };

beforeAll(async () => {
  runtime = await createTestI18nRuntime("en-US");
});

const buildComicSourceCards = (
  items: Parameters<typeof buildComicSourceCardsBase>[0],
) => buildComicSourceCardsBase(items, localization);
const buildReadingSourceCards = (
  items: Parameters<typeof buildReadingSourceCardsBase>[0],
) => buildReadingSourceCardsBase(items, localization);
const buildSourceSummaryPreviewSources = (
  summary: Parameters<typeof buildSourceSummaryPreviewSourcesBase>[0],
) => buildSourceSummaryPreviewSourcesBase(summary, localization);

describe("buildReadingSourceCards", () => {
  it("maps paged EPUB and PDF shelf items without inline cover payloads", () => {
    const sources = buildReadingSourceCards([
      {
        item_db_id: 1,
        item_id: "book-a",
        title: "Book A",
        item_type: "book",
        mode_capabilities: { reading: "native" },
        source_format: "epub",
        index_status: "indexed",
        cover: { thumbnail_url: "data:image/jpeg;base64,abc" },
      },
      {
        item_db_id: 2,
        item_id: "book-pdf",
        title: "Book PDF",
        item_type: "book",
        mode_capabilities: { reading: "native" },
        source_format: "pdf",
        index_status: "indexed",
        cover: { thumbnail_url: "/pdf-thumb.jpg" },
      },
    ]);

    expect(sources[0]).toMatchObject({
      id: "epub:book-a",
      sourceType: "epub",
      collectionId: "reading",
      coverImage: undefined,
    });
    expect(sources[1]).toMatchObject({
      id: "pdf:book-pdf:0",
      sourceType: "pdf",
      collectionId: "reading",
    });
    expect(sources[1].coverImage).toContain("/pdf-thumb.jpg");
  });

  it("preserves queued and failed index states", () => {
    const sources = buildReadingSourceCards([
      {
        item_db_id: 3,
        item_id: "queued",
        title: "Queued Book",
        item_type: "book",
        mode_capabilities: { reading: "native" },
        source_format: "epub",
        index_status: "queued",
      },
      {
        item_db_id: 4,
        item_id: "blocked",
        title: "Blocked Book",
        item_type: "book",
        mode_capabilities: { reading: "unsupported" },
        source_format: "azw3",
        index_status: "failed",
        index_error: "DRM protection detected",
      },
    ]);

    expect(sources[0]).toMatchObject({ stat: "Queued" });
    expect(sources[0]).not.toHaveProperty("isProblem");
    expect(sources[1]).toMatchObject({
      stat: "DRM blocked",
      isProblem: true,
      problemLabel: "DRM blocked",
      problemDetail:
        "This file is protected by DRM. Add a DRM-free copy to continue.",
    });
  });
});

describe("buildComicSourceCards", () => {
  it("adds readable comics to the Visual Reading collection", () => {
    const sources = buildComicSourceCards([
      {
        id: "comic-id",
        filename: "sample.cbz",
        title: "Sample Comic",
        format: "cbz",
        page_count: 184,
        thumbnail_url:
          "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
        metadata: {},
      },
    ]);

    expect(sources).toMatchObject([
      {
        id: "comic:comic-id",
        sourceType: "comic",
        itemId: "comic-id",
        collectionId: "visual-reading",
        title: "Sample Comic",
        subtitle: "CBZ comic",
        stat: "184 pages",
        isProblem: false,
      },
    ]);
  });

  it("keeps invalid comic archives as problem cards without reader action", () => {
    const sources = buildComicSourceCards([
      {
        id: "bad-id",
        filename: "bad.cbz",
        title: "bad",
        format: "cbz",
        page_count: 0,
        thumbnail_url: null,
        metadata: { error: "Comic archive is not a valid ZIP/CBZ file" },
      },
    ]);

    expect(sources).toMatchObject([
      {
        id: "comic:bad-id",
        sourceType: "comic",
        itemId: "bad-id",
        collectionId: "visual-reading",
        title: "bad",
        subtitle: "Unreadable archive",
        stat: "Needs attention",
        isProblem: true,
        problemDetail:
          "NoQuitLingo found this comic, but it does not contain readable image pages.",
      },
    ]);
  });
});

describe("buildSourceSummaryPreviewSources", () => {
  it("preserves audiobook media-plane provenance", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: {
          count: 1,
          previews: [
            {
              id: "audiobook:local:device-book",
              source_type: "audiobook",
              item_id: "device-book",
              title: "Device Book",
              audiobook_origin: "local",
              audiobook_availability: ["local"],
            },
          ],
        },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.audiobook[0]).toMatchObject({
      id: "audiobook:local:device-book",
      subtitle: "",
      audiobookOrigin: "local",
      audiobookAvailability: ["local"],
    });
  });

  it("builds source cards from lightweight summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:book-a",
              source_type: "epub",
              item_id: "book-a",
              title: "Book A",
              subtitle: "Book Author",
              summary: "A readable book",
              stat: "3 chapters",
              cover_url: "https://example.com/book-a.jpg",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading).toEqual([
      expect.objectContaining({
        id: "epub:1:book-a",
        sourceType: "epub",
        itemId: "book-a",
        collectionId: "reading",
        title: "Book A",
        subtitle: "Book Author",
        summary: "A readable book",
        stat: "3 chapters",
        coverImage: "https://example.com/book-a.jpg",
      }),
    ]);
    expect(sources.podcast).toEqual([]);
  });

  it("prefers summary thumbnail URLs over original cover URLs", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:book-a",
              source_type: "epub",
              item_id: "book-a",
              title: "Book A",
              subtitle: "Local Library",
              cover_url:
                "/api/content/asset?source_id=local-book:book-a:0&path=cover",
              thumbnail_url:
                "/api/content/asset?source_id=local-book:book-a:0&path=cover-thumb&v=v1",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading[0].coverImage).toContain("path=cover-thumb");
    expect(sources.reading[0].coverImage).toContain("v=v1");
  });

  it("falls back from blank summary thumbnails to original cover URLs", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:book-a",
              source_type: "epub",
              item_id: "book-a",
              title: "Book A",
              subtitle: "Local Library",
              cover_url:
                "/api/content/asset?source_id=local-book:book-a:0&path=cover",
              thumbnail_url: "   ",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading[0].coverImage).toContain("path=cover");
  });

  it("preserves failed conversion problem state from summary previews", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:1:local-book-drm",
              source_type: "epub",
              item_id: "local-book-drm",
              title: "DRM Book",
              subtitle: "Local EPUB Library",
              summary: "AZW3 DRM blocked. Import a DRM-free EPUB instead.",
              stat: "DRM blocked",
              is_problem: true,
              problem_label: "DRM blocked",
              problem_detail:
                "AZW3 DRM blocked. Import a DRM-free EPUB instead.",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading[0]).toMatchObject({
      itemId: "local-book-drm",
      stat: "DRM blocked",
      isProblem: true,
      problemLabel: "DRM blocked",
      problemDetail:
        "This file is protected by DRM. Add a DRM-free copy to continue.",
    });
  });

  it("preserves PDF source type for reading preview cards", () => {
    const sources = buildSourceSummaryPreviewSources({
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "pdf:book-pdf:0",
              source_type: "pdf",
              item_id: "book-pdf",
              title: "Book PDF",
              subtitle: "Local PDF Library",
              summary: "A fixed-layout PDF",
              stat: "12 pages",
            },
          ],
        },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });

    expect(sources.reading[0]).toMatchObject({
      id: "pdf:book-pdf:0",
      sourceType: "pdf",
      itemId: "book-pdf",
      collectionId: "reading",
      title: "Book PDF",
      stat: "12 pages",
    });
  });
});
