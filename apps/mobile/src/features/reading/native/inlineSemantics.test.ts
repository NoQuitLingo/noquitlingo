import { describe, expect, it } from "vitest";
import type { ContentBlock } from "@lumoralingo/shared";

import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import {
  applyInlineSemanticsToNativeTokens,
  buildNativeInlineTextRuns,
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
