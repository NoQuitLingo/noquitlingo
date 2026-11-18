import { describe, expect, it } from "vitest";
import type { ContentBlock } from "@lumoralingo/shared";

import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import {
  applyInlineSemanticsToNativeTokens,
  buildNativeInlineTextRuns,
  buildNativeBlockSentenceInlineSpans,
  getNativeSentenceInlineSpans,
} from "./inlineSemantics";

describe("native EPUB inline semantics", () => {
  it("converts block offsets into sentence-relative spans", () => {
    const block: ContentBlock = {
      type: "paragraph",
      text: "Area is x2. Next.",
      sentences: ["Area is x2.", "Next."],
      sentence_spans: [
        { start: 0, end: 11 },
        { start: 12, end: 17 },
      ],
      inline_spans: [
        { kind: "superscript", start: 9, end: 10 },
        { kind: "emphasis", start: 12, end: 16 },
      ],
    };

    expect(getNativeSentenceInlineSpans(block, 0)).toEqual([
      { kind: "superscript", start: 9, end: 10 },
    ]);
    expect(getNativeSentenceInlineSpans(block, 1)).toEqual([
      { kind: "emphasis", start: 0, end: 4 },
    ]);
  });

  it("skips all offset preparation when a paragraph has no inline spans", () => {
    const block: ContentBlock = {
      type: "paragraph",
      sentences: ["First.", "Second."],
      get text(): string {
        throw new Error("Plain paragraphs must not resolve text offsets");
      },
    };
    expect(getNativeSentenceInlineSpans(block, 1)).toEqual([]);
    expect(buildNativeBlockSentenceInlineSpans(block)).toEqual([]);
  });

  it("resolves fallback offsets once while preserving repeated sentences", () => {
    let textReads = 0;
    const block: ContentBlock = {
      type: "paragraph",
      sentences: ["Again.", "Again.", "Again."],
      get text() {
        textReads++;
        return "Again. Again. Again.";
      },
      inline_spans: [{ kind: "emphasis", start: 7, end: 12 }],
    };
    expect(buildNativeBlockSentenceInlineSpans(block)).toEqual([
      [],
      [{ kind: "emphasis", start: 0, end: 5 }],
      [],
    ]);
    expect(textReads).toBe(1);
  });

  it("preserves source style ordering, nesting and shared-boundary hard breaks", () => {
    const block: ContentBlock = {
      type: "paragraph",
      sentences: ["First", "Next", "Final"],
      sentence_spans: [
        { start: 0, end: 5 },
        { start: 5, end: 9 },
        { start: 10, end: 15 },
      ],
      inline_spans: [
        { kind: "emphasis", start: 4, end: 12 },
        { kind: "strong", start: 1, end: 14 },
        { kind: "hard_break", start: 5, end: 6 },
        { kind: "hard_break", start: 10, end: 9 },
        { kind: "superscript", start: 2, end: 3 },
        { kind: "emphasis", start: NaN, end: 9 },
        { kind: "emphasis", start: 9, end: 3 },
      ],
    };
    expect(buildNativeBlockSentenceInlineSpans(block)).toEqual(
      block.sentences!.map((_, index) =>
        getNativeSentenceInlineSpans(block, index),
      ),
    );
  });

  it.each([
    [
      { start: 8, end: 14 },
      { start: 0, end: 6 },
    ],
    [
      { start: 0, end: 9 },
      { start: 4, end: 12 },
    ],
    [
      { start: 0, end: 0 },
      { start: 0, end: 6 },
    ],
  ])(
    "retains slicing semantics for unusual explicit sentence ranges %j",
    (...sentence_spans) => {
      const block: ContentBlock = {
        type: "paragraph",
        sentences: ["First.", "Second."],
        sentence_spans,
        inline_spans: [
          { kind: "emphasis", start: 2, end: 10 },
          { kind: "hard_break", start: 4, end: 5 },
        ],
      };
      expect(buildNativeBlockSentenceInlineSpans(block)).toEqual(
        block.sentences!.map((_, index) =>
          getNativeSentenceInlineSpans(block, index),
        ),
      );
    },
  );

  it("visits only intersecting style ranges instead of scanning all styles for every sentence", () => {
    let startReads = 0;
    const count = 200;
    const block: ContentBlock = {
      type: "paragraph",
      sentences: Array(count).fill("A sentence."),
      sentence_spans: Array.from({ length: count }, (_, index) => ({
        start: index * 20,
        end: index * 20 + 11,
      })),
      inline_spans: Array.from({ length: count }, (_, index) => ({
        kind: "emphasis",
        get start() {
          startReads++;
          return index * 20 + 2;
        },
        end: index * 20 + 5,
      })),
    };
    const output = buildNativeBlockSentenceInlineSpans(block);
    expect(output).toHaveLength(count);
    expect(
      output.every(
        (spans) =>
          spans.length === 1 && spans[0].start === 2 && spans[0].end === 5,
      ),
    ).toBe(true);
    expect(startReads).toBeLessThanOrEqual(count * 4);
  });

  it("renders one hard-break run while preserving nested semantics", () => {
    const runs = buildNativeInlineTextRuns("x2 then", [
      { kind: "superscript", start: 1, end: 2 },
      { kind: "hard_break", start: 2, end: 3 },
    ]);

    expect(runs.filter((run) => run.hardBreak)).toHaveLength(1);
    expect(runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "2",
          inlineSemantics: ["superscript"],
        }),
        expect.objectContaining({ text: "\n", hardBreak: true }),
        expect.objectContaining({ text: "then" }),
      ]),
    );
  });

  it("adds semantic styles without dropping token lookup metadata", () => {
    const text = "Area is x2 then.";
    const tokens = buildNativeSentenceTokenSpans({
      text,
      preserveWordBoundaries: true,
    });
    const rendered = applyInlineSemanticsToNativeTokens(tokens, [
      { kind: "superscript", start: 9, end: 10 },
      { kind: "hard_break", start: 10, end: 11 },
    ]);

    expect(rendered.filter((token) => token.hardBreak)).toHaveLength(1);
    expect(rendered).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "2",
          lookupText: "x2",
          inlineSemantics: ["superscript"],
        }),
        expect.objectContaining({ text: "then", lookupText: "then" }),
      ]),
    );
  });
});
