import { describe, expect, it } from "vitest";
import { normalizeArticleNodes } from "./normalizeArticleNodes";

const makeArticle = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 7,
    title: "Reading Title",
    author: "Author",
    content: "Heading text. First sentence. Second sentence. Third sentence.",
    created_at: "2026-04-21T10:00:00.000Z",
    updated_at: "2026-04-21T10:00:00.000Z",
    book_code: "demo",
    source_id: "epub:book-id:7",
    status: "in_progress",
    blocks: [
      { type: "heading", text: "Heading text", level: 2 },
      {
        type: "paragraph",
        sentences: ["First sentence.", "Second sentence."],
      },
      {
        type: "image",
        image_path: "images/cover.jpg",
        alt: "Cover",
        caption: "Cover caption",
      },
      {
        type: "paragraph",
        sentences: ["Third sentence."],
      },
    ],
    sentence_count: 3,
    word_count: 6,
    highlightSet: {},
    studyHighlightSet: {},
    studyWordSet: new Set<string>(),
    studyPhraseSet: new Set<string>(),
    unclearSentenceMap: {},
    metadata: { filename: "demo.epub" },
    ...overrides,
  }) as any;

describe("normalizeArticleNodes", () => {
  it("preserves block order and assigns stable node ids", () => {
    const normalized = normalizeArticleNodes(makeArticle());

    expect(normalized.nodes.map((node) => node.kind)).toEqual([
      "heading",
      "paragraph",
      "image",
      "paragraph",
    ]);
    expect(normalized.nodes.map((node) => node.nodeId)).toEqual([
      "heading:0",
      "paragraph:1",
      "image:2",
      "paragraph:3",
    ]);
    expect(normalized.nodes.map((node) => node.blockIndex)).toEqual([0, 1, 2, 3]);
  });

  it("computes sentence ranges for paragraph nodes and exposes a sentence map", () => {
    const normalized = normalizeArticleNodes(makeArticle());

    expect(normalized.totalSentenceCount).toBe(3);
    expect(normalized.sentenceToNodeIndex).toEqual({ 0: 1, 1: 1, 2: 3 });

    expect(normalized.nodes[1]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 0,
      sentenceEndIndex: 1,
      sentences: ["First sentence.", "Second sentence."],
    });

    expect(normalized.nodes[3]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 2,
      sentenceEndIndex: 2,
      sentences: ["Third sentence."],
    });
  });

  it("keeps non-paragraph metadata available for native blocks", () => {
    const normalized = normalizeArticleNodes(makeArticle());

    expect(normalized.nodes[0]).toMatchObject({
      kind: "heading",
      text: "Heading text",
      level: 2,
    });

    expect(normalized.nodes[2]).toMatchObject({
      kind: "image",
      imagePath: "images/cover.jpg",
      alt: "Cover",
      caption: "Cover caption",
    });
  });
});
