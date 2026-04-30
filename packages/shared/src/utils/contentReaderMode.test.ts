import { describe, expect, it } from "vitest";

import {
  getEpubClientReaderMode,
  getEpubUnitMetricLabel,
  parseResumeLocator,
} from "./contentReaderMode";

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
      getEpubClientReaderMode({ metadata: { content_profile: "fixed_layout" } }),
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
      getEpubUnitMetricLabel({ content_profile: "image_pages", sentence_count: 0 }),
    ).toBe("Image pages");
    expect(
      getEpubUnitMetricLabel({ content_profile: "fixed_layout", sentence_count: 0 }),
    ).toBe("Fixed layout");
    expect(
      getEpubUnitMetricLabel({ content_profile: "mixed", sentence_count: 4 }),
    ).toBe("Mixed · 4 sentences");
    expect(
      getEpubUnitMetricLabel({ content_profile: "prose", sentence_count: 2 }),
    ).toBe("2 sentences");
  });
});

describe("parseResumeLocator", () => {
  it("prefers valid sentence locators and falls back to legacy resume_sentence_index", () => {
    expect(
      parseResumeLocator({
        resume_locator: { kind: "sentence", sentence_index: 12 },
        resume_sentence_index: 3,
      }),
    ).toEqual({ kind: "sentence", sentenceIndex: 12 });

    expect(parseResumeLocator({ resume_sentence_index: 3 })).toEqual({
      kind: "sentence",
      sentenceIndex: 3,
    });
  });

  it("accepts page locators and ignores unknown or invalid locator shapes", () => {
    expect(
      parseResumeLocator({ resume_locator: { kind: "page", page_index: 4 } }),
    ).toEqual({ kind: "page", pageIndex: 4 });

    expect(parseResumeLocator({ resume_locator: { kind: "region" } })).toBeNull();
    expect(parseResumeLocator({ resume_sentence_index: -1 })).toBeNull();
  });
});
