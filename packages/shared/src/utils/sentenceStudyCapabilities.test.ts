import { describe, expect, it } from "vitest";

import {
  getSentenceStudySentenceCount,
  hasSentenceStudyCapableUnits,
  canOpenSentenceStudySourceMode,
  isSentenceStudyCapableArticle,
  isSentenceStudyCapableBundle,
  selectReadingResumeSourceId,
  selectSentenceStudyResumeSourceId,
} from "./sentenceStudyCapabilities";

describe("isSentenceStudyCapableArticle", () => {
  it("rejects units that explicitly do not support sentence study", () => {
    expect(
      isSentenceStudyCapableArticle({
        sentence_count: 2,
        capabilities: { supports_sentence_study: false },
      }),
    ).toBe(false);
  });

  it("accepts legacy units without capabilities when sentences exist", () => {
    expect(isSentenceStudyCapableArticle({ sentence_count: 2 })).toBe(true);
  });

  it("rejects units without sentences", () => {
    expect(isSentenceStudyCapableArticle({ sentence_count: 0 })).toBe(false);
  });

  it("accepts supported units with sentences", () => {
    expect(
      isSentenceStudyCapableArticle({
        sentence_count: 2,
        capabilities: { supports_sentence_study: true },
      }),
    ).toBe(true);
  });
});

describe("isSentenceStudyCapableBundle", () => {
  it("rejects bundles that explicitly do not support sentence study", () => {
    expect(
      isSentenceStudyCapableBundle({
        sentence_count: 2,
        metadata: { capabilities: { supports_sentence_study: false } },
      }),
    ).toBe(false);
  });

  it("rejects bundles without sentences", () => {
    expect(
      isSentenceStudyCapableBundle({
        sentence_count: 0,
        metadata: { capabilities: { supports_sentence_study: true } },
      }),
    ).toBe(false);
  });

  it("counts paragraph block sentences for legacy bundles", () => {
    const bundle = {
      blocks: [
        { type: "image", image_path: "Images/panel.jpg" },
        { type: "paragraph", sentences: ["One.", "Two."] },
      ],
    };

    expect(getSentenceStudySentenceCount(bundle)).toBe(2);
    expect(isSentenceStudyCapableBundle(bundle)).toBe(true);
  });
});

describe("selectReadingResumeSourceId", () => {
  it("only resumes genuine unfinished reading progress", () => {
    expect(
      selectReadingResumeSourceId([
        {
          source_id: "epub:book:untouched",
          content_progress: {
            current_index: 0,
            total: 10,
            updated_at: null,
          },
        },
        {
          source_id: "epub:book:complete",
          content_progress: {
            current_index: 10,
            total: 10,
            updated_at: "2026-06-03T10:00:00Z",
          },
        },
      ]),
    ).toBeNull();
  });

  it("chooses the most recently updated unfinished reading chapter", () => {
    expect(
      selectReadingResumeSourceId([
        {
          source_id: "epub:book:older",
          content_progress: {
            current_index: 2,
            total: 10,
            updated_at: "2026-06-01T10:00:00Z",
          },
        },
        {
          source_id: "epub:book:newer",
          content_progress: {
            current_index: 5,
            total: 10,
            updated_at: "2026-06-02T10:00:00Z",
          },
        },
      ]),
    ).toBe("epub:book:newer");
  });
});

describe("selectSentenceStudyResumeSourceId", () => {
  it("does not offer Resume for a capable chapter that was never studied", () => {
    expect(
      selectSentenceStudyResumeSourceId([
        {
          source_id: "epub:book:1",
          sentence_count: 3,
          status: "not_started",
          capabilities: { supports_sentence_study: true },
        },
      ]),
    ).toBeNull();
  });

  it("does not mistake ordinary reading progress for sentence-study activity", () => {
    expect(
      selectSentenceStudyResumeSourceId([
        {
          source_id: "epub:book:1",
          sentence_count: 3,
          status: "in_progress",
          content_progress: {
            current_index: 2,
            total: 3,
            updated_at: "2026-06-01T10:00:00Z",
          },
          capabilities: { supports_sentence_study: true },
        },
      ]),
    ).toBeNull();
  });

  it("does not offer Resume after sentence study is complete", () => {
    expect(
      selectSentenceStudyResumeSourceId([
        {
          source_id: "epub:book:complete",
          sentence_count: 3,
          last_studied_at: "2026-06-02T10:00:00Z",
          study_progress: {
            current_index: 3,
            total: 3,
            studied_count: 3,
          },
          capabilities: { supports_sentence_study: true },
        },
      ]),
    ).toBeNull();
  });

  it("chooses the most recently studied unfinished capable chapter", () => {
    expect(
      selectSentenceStudyResumeSourceId([
        {
          source_id: "epub:book:older",
          sentence_count: 3,
          last_studied_at: "2026-06-01T10:00:00Z",
          study_progress: {
            current_index: 1,
            total: 3,
            studied_count: 1,
          },
          capabilities: { supports_sentence_study: true },
        },
        {
          source_id: "epub:book:newer",
          sentence_count: 3,
          last_studied_at: "2026-06-02T10:00:00Z",
          study_progress: {
            current_index: 2,
            total: 3,
            studied_count: 2,
          },
          capabilities: { supports_sentence_study: true },
        },
      ]),
    ).toBe("epub:book:newer");
  });

  it("skips unsupported units when choosing resume target", () => {
    expect(
      selectSentenceStudyResumeSourceId([
        {
          source_id: "epub:comic:0",
          sentence_count: 0,
          last_studied_at: "2026-06-02T10:00:00Z",
          study_progress: { studied_count: 2 },
          capabilities: { supports_sentence_study: false },
        },
        {
          source_id: "epub:book:1",
          sentence_count: 3,
          last_studied_at: "2026-06-01T10:00:00Z",
          study_progress: { studied_count: 1 },
          capabilities: { supports_sentence_study: true },
        },
      ]),
    ).toBe("epub:book:1");
  });
});

describe("hasSentenceStudyCapableUnits", () => {
  it("rejects sources whose units are all unsupported", () => {
    expect(
      hasSentenceStudyCapableUnits([
        {
          source_id: "epub:comic:0",
          sentence_count: 0,
          capabilities: { supports_sentence_study: false },
        },
      ]),
    ).toBe(false);
  });

  it("accepts sources with at least one supported unit", () => {
    expect(
      hasSentenceStudyCapableUnits([
        {
          source_id: "epub:comic:0",
          sentence_count: 0,
          capabilities: { supports_sentence_study: false },
        },
        {
          source_id: "epub:book:1",
          sentence_count: 3,
          capabilities: { supports_sentence_study: true },
        },
      ]),
    ).toBe(true);
  });
});

describe("canOpenSentenceStudySourceMode", () => {
  it("does not expose source-level sentence study while detail is unknown or loading", () => {
    expect(canOpenSentenceStudySourceMode(undefined)).toBe(false);
    expect(
      canOpenSentenceStudySourceMode({
        loading: true,
        hasSentenceStudyUnits: true,
      }),
    ).toBe(false);
  });

  it("only exposes source-level sentence study after detail confirms capable units", () => {
    expect(
      canOpenSentenceStudySourceMode({
        loading: false,
        hasSentenceStudyUnits: false,
      }),
    ).toBe(false);
    expect(
      canOpenSentenceStudySourceMode({
        loading: false,
        hasSentenceStudyUnits: true,
      }),
    ).toBe(true);
  });
});
