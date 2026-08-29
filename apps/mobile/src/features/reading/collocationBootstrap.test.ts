import { describe, expect, it } from "vitest";

import {
  buildInitialReadingCollocationEntries,
  getReadingArticleSentences,
  getReadingCollocationCacheScopeKey,
  isReadingCollocationBootstrapEligible,
  resolveReadingCollocationBootstrapEnabled,
} from "./collocationBootstrap";

const article = {
  id: "epub:book:1",
  source_id: "epub:book:1",
  blocks: [
    { type: "heading", text: "Heading" },
    {
      type: "paragraph",
      sentences: ["First sentence.", "Second sentence."],
    },
  ],
  collocation_bootstrap: {
    anchor_index: 1,
    anchor_source: "server_resume",
    start_index: 0,
    end_index: 1,
    requested_sentence_count: 2,
    cache_hit_count: 2,
    cache_miss_count: 0,
    entries: [
      { sentence_index: 0, collocations: [] },
      {
        sentence_index: 1,
        collocations: [
          {
            text: "Second sentence",
            start_word_idx: 0,
            end_word_idx: 1,
            difficulty: 2,
            reasoning: null,
            key_word: null,
            confidence: null,
          },
        ],
      },
    ],
  },
} as any;

describe("reading collocation bootstrap", () => {
  it("maps indexed cached and cached-empty results onto exact article sentences", () => {
    const sentences = getReadingArticleSentences(article);

    expect(sentences).toEqual(["First sentence.", "Second sentence."]);
    expect(buildInitialReadingCollocationEntries(article, sentences)).toEqual([
      { sentence: "First sentence.", collocations: [] },
      {
        sentence: "Second sentence.",
        collocations: [
          {
            text: "Second sentence",
            start_word_idx: 0,
            end_word_idx: 1,
            difficulty: 2,
          },
        ],
      },
    ]);
  });

  it("normalizes whitespace and removes blank slots like the native renderer", () => {
    const withWhitespace = {
      ...article,
      blocks: [
        {
          type: "paragraph",
          sentences: ["  First sentence.  ", "   ", "Second sentence."],
        },
      ],
    };

    expect(getReadingArticleSentences(withWhitespace)).toEqual([
      "First sentence.",
      "Second sentence.",
    ]);
  });

  it("drops invalid indexes instead of priming the wrong sentence", () => {
    const invalid = {
      ...article,
      collocation_bootstrap: {
        ...article.collocation_bootstrap,
        entries: [{ sentence_index: 99, collocations: [] }],
      },
    };

    expect(buildInitialReadingCollocationEntries(invalid)).toEqual([]);
  });

  it("scopes cache state by source and preview mode", () => {
    expect(getReadingCollocationCacheScopeKey(article, true)).toBe(
      "epub:book:1:bootstrap",
    );
    expect(getReadingCollocationCacheScopeKey(article, false)).toBe(
      "epub:book:1:baseline",
    );
    expect(getReadingCollocationCacheScopeKey(null, true)).toBe("");
  });

  it("enables normal reading by default and keeps review out of phase one", () => {
    expect(
      resolveReadingCollocationBootstrapEnabled({
        isReviewMode: false,
        previewDiagnosticsEnabled: false,
        storedPreviewMode: "off",
      }),
    ).toBe(true);
    expect(
      resolveReadingCollocationBootstrapEnabled({
        isReviewMode: false,
        previewDiagnosticsEnabled: true,
        storedPreviewMode: "off",
      }),
    ).toBe(false);
    expect(
      resolveReadingCollocationBootstrapEnabled({
        isReviewMode: true,
        previewDiagnosticsEnabled: true,
        storedPreviewMode: "on",
      }),
    ).toBe(false);
  });

  it("limits phase-one bootstrap to EPUB and legacy EPUB ids", () => {
    expect(isReadingCollocationBootstrapEligible("epub:book:1")).toBe(true);
    expect(isReadingCollocationBootstrapEligible("legacy-book-id")).toBe(true);
    expect(isReadingCollocationBootstrapEligible("plain_text:note:1")).toBe(
      false,
    );
  });
});
