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
  it("retains source layout through title suppression and paragraph chunking", () => {
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          { type: "heading", text: "Reading Title", text_align: "center" },
          {
            type: "paragraph",
            sentences: ["One.", "Two.", "Three.", "Four.", "Five."],
            first_line_indent_em: 2,
            text_align: "justify",
          },
        ],
      }),
    );
    expect(normalized.nodes[0]).toMatchObject({
      kind: "article-header",
      textAlign: "center",
    });
    expect(
      normalized.nodes.slice(1).map((node) => node.firstLineIndentEm),
    ).toEqual([2, 0, 0]);
    expect(normalized.totalSentenceCount).toBe(5);
    expect(normalized.sentenceToNodeIndex).toEqual({
      0: 1,
      1: 1,
      2: 2,
      3: 2,
      4: 3,
    });
  });

  it("puts the article title in scrollable content and suppresses duplicate title headings", () => {
    const normalized = normalizeArticleNodes(
      makeArticle({
        title: "Reading Title",
        blocks: [
          { type: "heading", text: "Reading Title", level: 1 },
          { type: "paragraph", sentences: ["First sentence."] },
        ],
        sentence_count: 1,
        word_count: 2,
      }),
    );

    expect(normalized.nodes.map((node) => node.kind)).toEqual([
      "article-header",
      "paragraph",
    ]);
    expect(normalized.nodes[0]).toMatchObject({
      kind: "article-header",
      title: "Reading Title",
      metaLine: "demo.epub · 1 sentence · 2 words",
    });
    expect(normalized.sentenceToNodeIndex).toEqual({ 0: 1 });
  });

  it("preserves block order and assigns stable node ids", () => {
    const normalized = normalizeArticleNodes(makeArticle());

    expect(normalized.nodes.map((node) => node.kind)).toEqual([
      "article-header",
      "heading",
      "paragraph",
      "image",
      "paragraph",
    ]);
    expect(normalized.nodes.map((node) => node.nodeId)).toEqual([
      "article-header",
      "heading:0",
      "paragraph:1",
      "image:2",
      "paragraph:3",
    ]);
    expect(normalized.nodes.map((node) => node.blockIndex)).toEqual([
      -1, 0, 1, 2, 3,
    ]);
  });

  it("computes sentence ranges for paragraph nodes and exposes a sentence map", () => {
    const normalized = normalizeArticleNodes(makeArticle());

    expect(normalized.totalSentenceCount).toBe(3);
    expect(normalized.sentenceToNodeIndex).toEqual({ 0: 2, 1: 2, 2: 4 });

    expect(normalized.nodes[2]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 0,
      sentenceEndIndex: 1,
      sentences: ["First sentence.", "Second sentence."],
    });

    expect(normalized.nodes[4]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 2,
      sentenceEndIndex: 2,
      sentences: ["Third sentence."],
    });
  });

  it("preserves list presentation metadata on paragraph nodes", () => {
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          {
            type: "paragraph",
            sentences: ["A nested ordered item."],
            list_kind: "ordered",
            list_level: 1,
            list_index: 3,
          },
        ],
      }),
    );

    expect(normalized.nodes[1]).toMatchObject({
      kind: "paragraph",
      listKind: "ordered",
      listLevel: 1,
      listIndex: 3,
    });
  });

  it("keeps a source paragraph together without changing its sentence anchors", () => {
    const sentences = ["“Good.", "Pay her first.", "I’ll chip in.”"];
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          {
            type: "paragraph",
            text: "“Good. Pay her first. I’ll chip in.”",
            sentences,
          },
          { type: "paragraph", text: "He nodded.", sentences: ["He nodded."] },
        ],
      }),
      { continuousProse: true },
    );

    expect(normalized.nodes.slice(1)).toMatchObject([
      { kind: "paragraph", sentences, flowSeparators: [" ", " ", ""] },
      { kind: "paragraph", sentences: ["He nodded."] },
    ]);
    expect(normalized.sentenceToNodeIndex).toEqual({ 0: 1, 1: 1, 2: 1, 3: 2 });
  });

  it("splits long paragraphs into small virtualized list cells even in continuous prose", () => {
    const sentences = Array.from(
      { length: 11 },
      (_, index) => `Long paragraph sentence ${index}.`,
    );
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          {
            type: "paragraph",
            block_id: "b-long",
            text: sentences.join(" "),
            sentences,
          },
        ],
        sentence_count: sentences.length,
      }),
      { continuousProse: true },
    );

    const paragraphNodes = normalized.nodes.filter(
      (node) => node.kind === "paragraph",
    );
    expect(paragraphNodes.map((node) => node.nodeId)).toEqual([
      "paragraph:0:0",
      "paragraph:0:1",
      "paragraph:0:2",
      "paragraph:0:3",
      "paragraph:0:4",
      "paragraph:0:5",
    ]);
    expect(
      paragraphNodes.map((node) =>
        node.kind === "paragraph" ? node.sentences.length : 0,
      ),
    ).toEqual([2, 2, 2, 2, 2, 1]);
    expect(normalized.sentenceToNodeIndex).toMatchObject({
      0: 1,
      1: 1,
      2: 2,
      3: 2,
      4: 3,
      5: 3,
      6: 4,
      7: 4,
      8: 5,
      9: 5,
      10: 6,
    });
  });

  it("prepares fallback sentence offsets once across all virtualized chunks", () => {
    const sentences = Array.from(
      { length: 10 },
      (_, index) => `Sentence ${index}.`,
    );
    const text = sentences.join(" ");
    let textReads = 0;
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          {
            type: "paragraph",
            sentences,
            get text() {
              textReads++;
              return text;
            },
            inline_spans: [
              {
                kind: "emphasis",
                start: text.lastIndexOf("Sentence 9"),
                end: text.lastIndexOf("Sentence 9") + 8,
              },
            ],
          },
        ],
      }),
    );
    const paragraphs = normalized.nodes.filter(
      (node) => node.kind === "paragraph",
    );
    expect(paragraphs).toHaveLength(5);
    expect(paragraphs[4].sentenceInlineSpans).toEqual([
      [],
      [{ kind: "emphasis", start: 0, end: 8 }],
    ]);
    expect(textReads).toBe(1);
  });

  it("does not read paragraph text for offset discovery when no inline styles exist", () => {
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          {
            type: "paragraph",
            sentences: Array(100).fill("A sentence."),
            get text() {
              throw new Error("Unexpected plain paragraph offset scan");
            },
          },
        ],
      }),
    );
    expect(normalized.totalSentenceCount).toBe(100);
    expect(
      normalized.nodes.filter((node) => node.kind === "paragraph"),
    ).toHaveLength(50);
  });

  it("preserves rich semantics without creating learning anchors", () => {
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          {
            type: "paragraph",
            text: "Area is x2. Next.",
            sentences: ["Area is x2.", "Next."],
            sentence_spans: [
              { start: 0, end: 11 },
              { start: 12, end: 17 },
            ],
            inline_spans: [{ kind: "superscript", start: 9, end: 10 }],
          },
          {
            type: "paragraph",
            text: "first\n  second",
            sentences: [],
            semantic_role: "preformatted",
            white_space: "pre",
          },
          { type: "horizontal_rule" },
        ],
        sentence_count: 2,
      }),
    );

    expect(normalized.totalSentenceCount).toBe(2);
    expect(normalized.nodes.map((node) => node.kind)).toEqual([
      "article-header",
      "paragraph",
      "non-sentence",
      "horizontal-rule",
    ]);
    expect(normalized.nodes[1]).toMatchObject({
      kind: "paragraph",
      sentenceInlineSpans: [[{ kind: "superscript", start: 9, end: 10 }], []],
    });
    expect(normalized.nodes[2]).toMatchObject({
      kind: "non-sentence",
      whiteSpace: "pre",
    });
  });

  it("keeps non-paragraph metadata available for native blocks", () => {
    const normalized = normalizeArticleNodes(makeArticle());

    expect(normalized.nodes[1]).toMatchObject({
      kind: "heading",
      text: "Heading text",
      level: 2,
    });

    expect(normalized.nodes[3]).toMatchObject({
      kind: "image",
      imagePath: "images/cover.jpg",
      alt: "Cover",
      caption: "Cover caption",
    });
  });

  it("preserves backend block anchors without changing native node ids", () => {
    const normalized = normalizeArticleNodes(
      makeArticle({
        blocks: [
          {
            type: "paragraph",
            block_id: "b0",
            anchor_id: "epub:book-id:7#b0",
            sentences: ["First sentence."],
          },
          {
            type: "image",
            block_id: "b1",
            anchor_id: "epub:book-id:7#b1",
            page_index: 4,
            image_width: 1200,
            image_height: 1800,
            image_path: "images/cover.jpg",
          },
        ],
      }),
    );

    expect(normalized.nodes[1]).toMatchObject({
      kind: "paragraph",
      nodeId: "paragraph:0",
      blockId: "b0",
      anchorId: "epub:book-id:7#b0",
    });
    expect(normalized.nodes[2]).toMatchObject({
      kind: "image",
      nodeId: "image:1",
      blockId: "b1",
      anchorId: "epub:book-id:7#b1",
      pageIndex: 4,
      imageWidth: 1200,
      imageHeight: 1800,
    });
  });
});
