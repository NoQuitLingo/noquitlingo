import { beforeAll, describe, expect, it } from "vitest";
import { createTestI18nRuntime } from "@noquitlingo/i18n/testing";

import {
  getUnifiedArticleActivityTimestamp,
  getUnifiedArticleMetricLabel as getLocalizedUnifiedArticleMetricLabel,
  getUnifiedArticleProgressLabel as getLocalizedUnifiedArticleProgressLabel,
  type ArticleMetricLocalization,
} from "./articleMetricLabel";

let localization: ArticleMetricLocalization;

beforeAll(async () => {
  const runtime = await createTestI18nRuntime("en-US");
  localization = {
    formatter: runtime.formatter,
    t: runtime.t.bind(runtime),
  };
});

const getUnifiedArticleMetricLabel = (
  article: Parameters<typeof getLocalizedUnifiedArticleMetricLabel>[0],
) => getLocalizedUnifiedArticleMetricLabel(article, localization);
const getUnifiedArticleProgressLabel = (
  article: Parameters<typeof getLocalizedUnifiedArticleProgressLabel>[0],
) => getLocalizedUnifiedArticleProgressLabel(article, localization);

describe("getUnifiedArticleMetricLabel", () => {
  it("uses EPUB profile labels for page-like units", () => {
    expect(
      getUnifiedArticleMetricLabel({
        content_profile: "image_pages",
        sentence_count: 0,
      }),
    ).toBe("Image pages");

    expect(
      getUnifiedArticleMetricLabel({
        content_profile: "fixed_layout",
        sentence_count: 0,
      }),
    ).toBe("Fixed layout");

    expect(
      getUnifiedArticleMetricLabel({
        content_profile: "mixed",
        sentence_count: 4,
      }),
    ).toBe("Mixed · 4 sentences");
  });

  it("keeps legacy empty article fallback when no profile metadata exists", () => {
    expect(
      getUnifiedArticleMetricLabel({
        sentence_count: 0,
        word_count: 0,
      }),
    ).toBe("Read Article");
  });
});

describe("getUnifiedArticleActivityTimestamp", () => {
  it("uses content progress updated_at instead of legacy reading/study timestamps", () => {
    const legacyArticle = {
      content_progress: {
        anchor: { kind: "sentence" as const, index: 2 },
        current_index: 3,
        total: 8,
        updated_at: "2026-01-05T10:00:00Z",
      },
      last_read: "2026-01-06T10:00:00Z",
      last_studied_at: "2026-01-07T10:00:00Z",
    };
    expect(getUnifiedArticleActivityTimestamp(legacyArticle)).toBe(
      Date.parse("2026-01-05T10:00:00Z"),
    );
  });

  it("returns zero when a unit has no content progress timestamp", () => {
    const legacyArticle = {
      content_progress: { anchor: null, current_index: 0, total: 8 },
      last_studied_at: "2026-01-07T10:00:00Z",
    };
    expect(getUnifiedArticleActivityTimestamp(legacyArticle)).toBe(0);
  });
});

describe("getUnifiedArticleProgressLabel", () => {
  it("uses unified content progress instead of study or legacy reading progress", () => {
    expect(
      getUnifiedArticleProgressLabel({
        sentence_count: 20,
        content_progress: {
          anchor: { kind: "sentence", index: 4 },
          current_index: 5,
          total: 20,
        },
        study_progress: { studied_count: 12, total: 20 },
        reading_progress: { current_index: 9, total: 20 },
      }),
    ).toBe("5/20 progress");
  });

  it("shows total units when content progress has not started", () => {
    expect(
      getUnifiedArticleProgressLabel({
        content_profile: "image_pages",
        content_progress: {
          anchor: null,
          current_index: 0,
          total: 8,
        },
      }),
    ).toBe("8 pages");
  });
});
