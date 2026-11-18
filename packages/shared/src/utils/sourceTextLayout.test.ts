import { describe, expect, it } from "vitest";
import { getSourceTextLayout } from "./sourceTextLayout";

describe("source text layout", () => {
  it("preserves zero and applies indentation only at the canonical paragraph start", () => {
    expect(
      getSourceTextLayout({ first_line_indent_em: 0, text_align: "center" }),
    ).toEqual({ firstLineIndentEm: 0, textAlign: "center" });
    const source = { first_line_indent_em: 2, text_align: "justify" as const };
    expect(getSourceTextLayout(source)).toEqual({
      firstLineIndentEm: 2,
      textAlign: "justify",
    });
    expect(getSourceTextLayout(source, false)).toEqual({
      firstLineIndentEm: 0,
      textAlign: "justify",
    });
    expect(getSourceTextLayout({})).toEqual({});
  });

  it("does not turn nonfinite or unsupported values into styles", () => {
    for (const first_line_indent_em of [NaN, Infinity, -1, 4.1]) {
      expect(getSourceTextLayout({ first_line_indent_em })).toEqual({});
    }
  });
});
