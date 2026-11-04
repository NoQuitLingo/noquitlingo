import { describe, expect, it } from "vitest";

import type { ContentBlock } from "../content/types";
import {
  getNodeIndexForFragment,
  getSentenceRangeForNodes,
  normalizeReadingNodes,
} from "./readingNodes";

describe("normalizeReadingNodes", () => {
  it("carries source layout without repeating a paragraph indent at virtual seams", () => {
    const normalized = normalizeReadingNodes([
      { type: "heading", text: "I", text_align: "center" },
      {
        type: "paragraph",
        text: "One. Two. Three. Four.",
        sentences: ["One.", "Two.", "Three.", "Four."],
        first_line_indent_em: 2,
        text_align: "justify",
      },
      { type: "paragraph", sentences: ["Opening."], first_line_indent_em: 0 },
    ]);
    expect(normalized.nodes[0]).toMatchObject({
      text: "I",
      textAlign: "center",
    });
    expect(
      normalized.nodes.slice(1).map((node) => node.firstLineIndentEm),
    ).toEqual([2, 0, 0]);
    expect(normalized.totalSentenceCount).toBe(5);
    expect(normalized.sentenceToNodeIndex).toEqual({
      0: 1,
      1: 1,
      2: 1,
      3: 2,
      4: 3,
    });
  });

  const blocks: ContentBlock[] = [
    { type: "heading", text: "Chapter 1", level: 2 },
    { type: "paragraph", sentences: ["First.", "Second."] },
    { type: "image", image_path: "images/one.png", alt: "One" },
    { type: "paragraph", sentences: ["Third."] },
    { type: "subtitle", text: "A note" },
  ];

  it("maps global sentence indexes to paragraph node indexes", () => {
    const normalized = normalizeReadingNodes(blocks);

    expect(normalized.totalSentenceCount).toBe(3);
    expect(normalized.nodes.map((node) => node.kind)).toEqual([
      "heading",
      "paragraph",
      "image",
      "paragraph",
      "subtitle",
    ]);
    expect(normalized.sentenceToNodeIndex[0]).toBe(1);
    expect(normalized.sentenceToNodeIndex[1]).toBe(1);
    expect(normalized.sentenceToNodeIndex[2]).toBe(3);
    expect(normalized.nodes[1]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 0,
      sentenceEndIndex: 1,
    });
  });

  it("resolves a visible virtual-node range to the covered sentence range", () => {
    const normalized = normalizeReadingNodes(blocks);

    expect(getSentenceRangeForNodes(normalized.nodes, 1, 3)).toEqual({
      start: 0,
      end: 2,
    });
    expect(getSentenceRangeForNodes(normalized.nodes, 0, 0)).toBeNull();
  });

  it("splits large paragraphs into bounded sentence chunks", () => {
    const normalized = normalizeReadingNodes([
      {
        type: "paragraph",
        sentences: [
          "One.",
          "Two.",
          "Three.",
          "Four.",
          "Five.",
          "Six.",
          "Seven.",
        ],
        list_kind: "ordered",
        list_level: 1,
        list_index: 3,
      },
    ]);

    expect(normalized.nodes).toHaveLength(3);
    expect(normalized.nodes[0]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 0,
      sentenceEndIndex: 2,
      listKind: "ordered",
      listLevel: 1,
      listIndex: 3,
      showListMarker: true,
    });
    expect(normalized.nodes[1]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 3,
      sentenceEndIndex: 5,
      showListMarker: false,
    });
    expect(normalized.nodes[2]).toMatchObject({
      kind: "paragraph",
      sentenceStartIndex: 6,
      sentenceEndIndex: 6,
    });
    expect(normalized.sentenceToNodeIndex[6]).toBe(2);
  });

  it("keeps non-sentence rich blocks and sentence-relative semantics", () => {
    const normalized = normalizeReadingNodes([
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
    ]);

    expect(normalized.totalSentenceCount).toBe(2);
    expect(normalized.nodes.map((node) => node.kind)).toEqual([
      "paragraph",
      "non_sentence",
      "horizontal_rule",
    ]);
    expect(normalized.nodes[0]).toMatchObject({
      kind: "paragraph",
      sentenceInlineSpans: [[{ kind: "superscript", start: 9, end: 10 }], []],
    });
    expect(normalized.nodes[1]).toMatchObject({
      kind: "non_sentence",
      whiteSpace: "pre",
    });
  });

  it("preserves backend block anchors without changing legacy node ids", () => {
    const normalized = normalizeReadingNodes([
      {
        type: "paragraph",
        block_id: "b0",
        anchor_id: "epub:book:0#b0",
        source_fragment: "intro",
        sentences: ["First.", "Second."],
      } as ContentBlock,
      {
        type: "image",
        block_id: "b1",
        anchor_id: "epub:book:0#b1",
        source_fragment: "Chapter 1",
        page_index: 4,
        image_width: 1200,
        image_height: 1800,
        image_path: "images/one.png",
      } as ContentBlock,
    ]);

    expect(normalized.nodes[0]).toMatchObject({
      kind: "paragraph",
      nodeId: "paragraph:0:0",
      blockId: "b0",
      anchorId: "epub:book:0#b0",
      sourceFragment: "intro",
    });
    expect(normalized.nodes[1]).toMatchObject({
      kind: "image",
      nodeId: "image:1",
      blockId: "b1",
      anchorId: "epub:book:0#b1",
      sourceFragment: "Chapter 1",
      pageIndex: 4,
      imageWidth: 1200,
      imageHeight: 1800,
    });
    expect(getNodeIndexForFragment(normalized.nodes, "intro")).toBe(0);
    expect(getNodeIndexForFragment(normalized.nodes, "Chapter%201")).toBe(1);
    expect(getNodeIndexForFragment(normalized.nodes, "b1")).toBe(1);
  });
});
