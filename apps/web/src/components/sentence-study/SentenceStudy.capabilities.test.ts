import { describe, expect, it } from "vitest";

import {
  getSentenceStudySentenceCount,
  hasSentenceStudyCapableUnits,
  canOpenSentenceStudySourceMode,
  isSentenceStudyCapableArticle,
  isSentenceStudyCapableBundle,
  selectSentenceStudyResumeSourceId,
} from "@lumoralingo/shared";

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

describe("selectSentenceStudyResumeSourceId", () => {
  it("skips unsupported units when choosing resume target", () => {
    expect(
      selectSentenceStudyResumeSourceId([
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
