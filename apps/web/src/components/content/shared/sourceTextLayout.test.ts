import { describe, expect, it } from "vitest";
import {
  getReadingSentenceStyle,
  getReadingTextStyle,
} from "./sourceTextLayout";

it("normalizes quotation width without replacing source first-line instructions", () => {
  expect(
    getReadingTextStyle(
      { firstLineIndentEm: 1.2, textAlign: "justify" },
      "blockquote",
    ),
  ).toEqual({
    textIndent: "min(1.2em, 30%)",
    textAlign: "start",
    marginInline: 0,
    paddingInlineStart: "min(1.25em, 8%)",
    paddingInlineEnd: 0,
  });
});

it("resets inherited indentation only after a source paragraph’s first sentence", () => {
  expect(getReadingSentenceStyle({ firstLineIndentEm: 2 }, 0)).toBeUndefined();
  expect(getReadingSentenceStyle({ firstLineIndentEm: 2 }, 1)).toEqual({
    textIndent: 0,
  });
  expect(getReadingSentenceStyle({}, 1)).toBeUndefined();
});

describe("source heading style", () => {
  it("keeps explicit zero and centered source headings outside normalized quotes", () => {
    expect(
      getReadingTextStyle({ firstLineIndentEm: 0, textAlign: "center" }),
    ).toEqual({ textIndent: 0, textAlign: "center" });
  });
});
