import { describe, expect, it } from "vitest";
import { generateArticleHTML } from "./htmlGenerator";

const makeArticle = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "epub:book-id:7",
    source_id: "epub:book-id:7",
    title: "Reading Title",
    author: "Author",
    content: "Focus on the big deal clarity.",
    created_at: "2026-04-21T10:00:00.000Z",
    updated_at: "2026-04-21T10:00:00.000Z",
    book_code: "demo",
    status: "in_progress",
    blocks: [
      {
        type: "paragraph",
        sentences: ["Focus on the big deal clarity."],
      },
    ],
    sentence_count: 1,
    word_count: 6,
    highlightSet: {},
    studyHighlightSet: {},
    studyPhraseSet: new Set<string>(),
    unclearSentenceMap: {},
    metadata: { filename: "demo.epub" },
    ...overrides,
  }) as any;

describe("generateArticleHTML", () => {
  it("builds protected image urls from canonical source_id", () => {
    const html = generateArticleHTML(
      makeArticle({
        blocks: [
          {
            type: "image",
            image_path: "images/cover.jpg",
            alt: "Cover",
          },
        ],
      }),
      true,
      "http://127.0.0.1:8000",
      { min: 0, max: 99999 },
      {},
      new Set<string>(),
      "secret-token",
    );

    expect(html).toContain(
      "http://127.0.0.1:8000/api/content/asset?source_id=epub%3Abook-id%3A7&path=images%2Fcover.jpg&token=secret-token",
    );
  });

  it("removes the legacy badge and exposes a sentence jump bridge", () => {
    const html = generateArticleHTML(
      makeArticle(),
      true,
      "http://127.0.0.1:8000",
      { min: 0, max: 99999 },
      {},
      new Set<string>(),
      "secret-token",
    );

    expect(html).not.toContain("header-badge");
    expect(html).toContain("window.jumpToSentence");
    expect(html).toContain("article-kicker");
  });

  it("uses web-aligned classes for study, vocab, and collocation highlights", () => {
    const sentence = "Focus on the big deal clarity.";
    const html = generateArticleHTML(
      makeArticle({
        content: sentence,
        blocks: [
          {
            type: "paragraph",
            sentences: [sentence],
          },
        ],
        highlightSet: { clarity: 10 },
        studyHighlightSet: { focus: true },
      }),
      true,
      "http://127.0.0.1:8000",
      { min: 0, max: 99999 },
      {
        [sentence]: [
          {
            text: "big deal",
            start_word_idx: 3,
            end_word_idx: 4,
          },
        ],
      },
      new Set<string>(),
      "secret-token",
    );

    expect(html).toContain("study-highlight-warm");
    expect(html).toContain("vocab-highlight");
    expect(html).toContain("collocation-highlight");
  });
});
