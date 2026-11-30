import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";
import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  FileText: () => null,
  Headphones: () => null,
  Radio: () => null,
  Subtitles: () => null,
  Target: () => null,
}));

vi.mock("../../utils/navHelpers", () => ({
  safeTitle: (value?: string, fallback = "Untitled") => value || fallback,
  titleGlyph: (value?: string) => (value || "EN").slice(0, 2).toUpperCase(),
}));

import {
  buildContinueItems as buildContinueItemsBase,
  buildMobileCollectionCounts,
  buildSourceSummaryPreviewSources as buildSourceSummaryPreviewSourcesBase,
  shouldRefreshContinueForProgressSource,
} from "./navDashboardBuilders";

let runtime: I18nRuntime;
const t: I18nRuntime["t"] = (id, values) => runtime.t(id, values);
const formatNumber: LocaleFormatter["formatNumber"] = (value, options) =>
  runtime.formatter.formatNumber(value, options);
const resolveAsset = (value?: string | null) => value || undefined;

beforeAll(async () => {
  runtime = await createTestI18nRuntime("en-US");
});

const buildSourceSummaryPreviewSources = (
  input: Omit<
    Parameters<typeof buildSourceSummaryPreviewSourcesBase>[0],
    "formatNumber" | "t"
  >,
) => buildSourceSummaryPreviewSourcesBase({ ...input, formatNumber, t });

const buildContinueItems = (
  input: Omit<
    Parameters<typeof buildContinueItemsBase>[0],
    "formatNumber" | "t"
  >,
) => buildContinueItemsBase({ ...input, formatNumber, t });

const emptyCollections = {
  reading: { count: 0, previews: [] },
  audiobook: { count: 0, previews: [] },
  podcast: { count: 0, previews: [] },
  "visual-reading": { count: 0, previews: [] },
};

describe("mobile Home preview builders", () => {
  it("maps every Library category from the lightweight source summary", () => {
    const summary = {
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "epub:book-one",
              source_type: "epub",
              item_id: "book-one",
              title: "Book One",
              subtitle: "Book Author",
              thumbnail_url: "/covers/book-one-small.jpg",
            },
          ],
        },
        audiobook: {
          count: 1,
          previews: [
            {
              id: "audiobook:audio-one",
              source_type: "audiobook",
              item_id: "audio-one",
              title: "Audio One",
              stat: "12 tracks",
            },
          ],
        },
        podcast: {
          count: 1,
          previews: [
            {
              id: "podcast:feed:7",
              source_type: "podcast",
              item_id: "7",
              title: "Daily English",
              stat: "40 episodes",
            },
          ],
        },
        "visual-reading": {
          count: 1,
          previews: [
            {
              id: "comic:comic-one",
              source_type: "comic",
              item_id: "comic-one",
              title: "Comic One",
              stat: "24 pages",
            },
          ],
        },
      },
    } as any;

    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: resolveAsset,
      summary,
    });

    expect(Object.keys(sources)).toEqual([
      "reading",
      "podcast",
      "audiobook",
      "visual-reading",
    ]);
    expect(sources.reading[0]).toMatchObject({
      sourceType: "epub",
      itemId: "book-one",
      subtitle: "Book Author",
      coverImage: "/covers/book-one-small.jpg",
    });
    expect(sources.audiobook[0]).toMatchObject({
      subtitle: "",
      stat: "12 tracks",
    });
    expect(sources.podcast[0]?.stat).toBe("40 episodes");
    expect(sources["visual-reading"][0]?.stat).toBe("24 pages");
  });

  it("keeps PDF previews in Books and localizes failed-source copy", () => {
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: resolveAsset,
      summary: {
        collections: {
          ...emptyCollections,
          reading: {
            count: 2,
            previews: [
              {
                id: "pdf:reference:0",
                source_type: "pdf",
                item_id: "reference",
                title: "Reference Notes",
                stat: "395 pages",
              },
              {
                id: "epub:protected",
                source_type: "epub",
                item_id: "protected",
                title: "Protected Book",
                is_problem: true,
                problem_detail: "DRM conversion failed",
              },
            ],
          },
        },
      } as any,
    });

    expect(sources.reading[0]).toMatchObject({
      sourceType: "pdf",
      collectionId: "reading",
      stat: "395 pages",
    });
    expect(sources.reading[1]).toMatchObject({
      isProblem: true,
      stat: "DRM blocked",
      problemText:
        "This file is protected by DRM. Add a DRM-free copy to continue.",
    });
  });

  it("uses localized PDF copy for opaque titles while retaining resume identity", () => {
    const title = "92d075ae-482e-466b-bf8d-8c437f828df4";
    const sources = buildSourceSummaryPreviewSources({
      assetUrlResolver: resolveAsset,
      summary: {
        collections: {
          ...emptyCollections,
          reading: {
            count: 1,
            previews: [
              {
                id: "pdf:retained:0",
                source_type: "pdf",
                item_id: "retained",
                title,
              },
            ],
          },
        },
      } as any,
    });
    expect(sources.reading[0]).toMatchObject({
      title: "PDF",
      itemId: "retained",
    });
    const [resume] = buildContinueItems({
      assetUrlResolver: resolveAsset,
      continueRecords: [
        {
          id: "pdf:retained",
          source_type: "pdf",
          content_id: "retained",
          mode: "visual_reading",
          title,
          path: "/pdf/retained",
          native_progress_label: "Page 2/392",
          progress_percent: 1,
        },
      ],
    });
    expect(resume).toMatchObject({
      id: "pdf:retained",
      title: "PDF",
      subtitle: "Page 2/392",
      path: "/pdf/retained",
      progress: 1,
    });
  });

  it("derives exact category counts", () => {
    expect(
      buildMobileCollectionCounts({
        collections: {
          reading: { count: 4, previews: [] },
          audiobook: { count: 3, previews: [] },
          podcast: { count: 2, previews: [] },
          "visual-reading": { count: 1, previews: [] },
        },
      } as any),
    ).toEqual({
      reading: 4,
      podcast: 2,
      audiobook: 3,
      "visual-reading": 1,
    });
  });

  it("builds resume cards preserving revision-bound comic and PDF thumbnail URLs", () => {
    const items = buildContinueItems({
      assetUrlResolver: (value) =>
        value ? `https://fixture.test${value}` : undefined,
      continueRecords: [
        {
          id: "audio:1",
          source_type: "audiobook",
          content_id: "1",
          mode: "audiobook_casual",
          title: "Alice",
          path: "/audiobook/1",
          progress_percent: 35,
        },
        {
          id: "comic:1",
          source_type: "comic",
          content_id: "1",
          mode: "visual_reading",
          title: "Panels",
          path: "/comic/1",
          cover_image_url: `/api/content/delivery/cover/42/cover-thumb?v=sha256%3A${"a".repeat(64)}`,
        },
        {
          id: "pdf:reference",
          source_type: "pdf",
          content_id: "reference",
          mode: "visual_reading",
          title: "Reference Notes",
          path: "/pdf/reference",
          cover_image_url: `/api/content/delivery/cover/43/cover-thumb?v=sha256%3A${"b".repeat(64)}`,
        },
      ],
    });

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      title: "Alice",
      modeBadge: "Casual",
      progress: 35,
      path: "/audiobook/1",
    });
    expect(items[1]).toMatchObject({
      title: "Panels",
      modeBadge: "Comic",
      path: "/comic/1",
      coverImage: `https://fixture.test/api/content/delivery/cover/42/cover-thumb?v=sha256%3A${"a".repeat(64)}`,
    });
    expect(items[2]).toMatchObject({
      title: "Reference Notes",
      path: "/pdf/reference",
      coverImage: `https://fixture.test/api/content/delivery/cover/43/cover-thumb?v=sha256%3A${"b".repeat(64)}`,
    });
  });

  it.each([
    ["epub", true],
    ["podcast", true],
    ["comic", true],
    ["pdf", true],
    ["audiobook", false],
    [null, false],
  ])("refreshes Continue after %s progress: %s", (sourceType, expected) => {
    expect(shouldRefreshContinueForProgressSource(sourceType)).toBe(expected);
  });
});
