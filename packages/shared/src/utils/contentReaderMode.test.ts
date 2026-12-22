import { beforeAll, describe, expect, it } from "vitest";
import { createTestI18nRuntime } from "@noquitlingo/i18n/testing";
import type { ContentMetricLocalization } from "./contentReaderMode";

import {
  getEpubClientReaderMode,
  getEpubUnitMetricLabel as getLocalizedEpubUnitMetricLabel,
  parseResumeAnchor,
} from "./contentReaderMode";

let localization: ContentMetricLocalization;

beforeAll(async () => {
  const runtime = await createTestI18nRuntime("en-US");
  localization = {
    formatter: runtime.formatter,
    t: runtime.t.bind(runtime),
  };
});

const getEpubUnitMetricLabel = (
  input: Parameters<typeof getLocalizedEpubUnitMetricLabel>[0],
) => getLocalizedEpubUnitMetricLabel(input, localization);

describe("getEpubClientReaderMode", () => {
  it("keeps missing metadata and prose units on the prose reader", () => {
    expect(getEpubClientReaderMode({ sentence_count: 8 })).toBe("prose");
    expect(
      getEpubClientReaderMode({
        metadata: { content_profile: "prose", progress_unit: "sentence" },
        sentence_count: 8,
      }),
    ).toBe("prose");
  });

  it("routes page-like EPUB units to the page reader", () => {
    expect(
      getEpubClientReaderMode({ metadata: { content_profile: "image_pages" } }),
    ).toBe("page");
    expect(
      getEpubClientReaderMode({
        metadata: { content_profile: "fixed_layout" },
      }),
    ).toBe("page");
    expect(
      getEpubClientReaderMode({ metadata: { progress_unit: "region" } }),
    ).toBe("page");
  });

  it("keeps mixed units with usable paragraph sentences on the prose reader", () => {
    expect(
      getEpubClientReaderMode({
        metadata: { content_profile: "mixed" },
        blocks: [{ type: "paragraph", sentences: ["A real sentence."] }],
      }),
    ).toBe("prose");
    expect(
      getEpubClientReaderMode({
        metadata: { content_profile: "mixed" },
        blocks: [{ type: "image", image_path: "page-1.png" }],
      }),
    ).toBe("page");
  });
});

describe("getEpubUnitMetricLabel", () => {
  it("uses profile-aware labels instead of reporting zero sentences for page content", () => {
    expect(
      getEpubUnitMetricLabel({
        content_profile: "image_pages",
        sentence_count: 0,
      }),
    ).toBe("Image pages");
    expect(
      getEpubUnitMetricLabel({
        content_profile: "fixed_layout",
        sentence_count: 0,
      }),
    ).toBe("Fixed layout");
    expect(
      getEpubUnitMetricLabel({ content_profile: "mixed", sentence_count: 4 }),
    ).toBe("Mixed · 4 sentences");
    expect(
      getEpubUnitMetricLabel({ content_profile: "prose", sentence_count: 2 }),
    ).toBe("2 sentences");
  });
});

describe("parseResumeAnchor", () => {
  it("uses resume_anchor sentence indexes without falling back to legacy fields", () => {
    expect(
      parseResumeAnchor({
        resume_anchor: { kind: "sentence", index: 12 },
        resume_locator: { kind: "sentence", sentence_index: 12 },
        resume_sentence_index: 3,
      } as any),
    ).toEqual({ kind: "sentence", index: 12 });

    expect(parseResumeAnchor({ resume_sentence_index: 3 } as any)).toBeNull();
  });

  it("accepts page anchors and ignores unknown or invalid anchor shapes", () => {
    expect(
      parseResumeAnchor({ resume_anchor: { kind: "page", index: 4 } }),
    ).toEqual({ kind: "page", index: 4 });

    expect(parseResumeAnchor({ resume_anchor: { kind: "region" } })).toBeNull();
    expect(
      parseResumeAnchor({ resume_anchor: { kind: "sentence", index: -1 } }),
    ).toBeNull();
    expect(
      parseResumeAnchor({
        resume_locator: { kind: "page", page_index: 4 },
      } as any),
    ).toBeNull();
  });
});
