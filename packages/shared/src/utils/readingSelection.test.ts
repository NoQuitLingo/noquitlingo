import { describe, expect, it } from "vitest";
import {
  fromContentNoteTextRange,
  resolveReadingSelection,
  toContentNoteTextRange,
} from "./readingSelection";
import { buildReadingSentenceSpans } from "./readingSentence";

describe("reading source ranges", () => {
  it("anchors the selected occurrence across nodes and a surrogate pair", () => {
    const source = { sentenceIndex: 4, revision: "r1", text: "🍞 pan.\npan." };
    const selection = resolveReadingSelection(
      source,
      ["🍞 pan.\np", "an."],
      { fragment: 0, offset: 8 },
      { fragment: 1, offset: 2 },
    );
    expect(selection).toMatchObject({
      start: 8,
      end: 11,
      text: "pan",
      unit: "utf16",
    });
    const note = toContentNoteTextRange(source, selection);
    expect(note).toMatchObject({
      start_offset: 7,
      end_offset: 10,
      offset_unit: "unicode_code_point",
    });
    const locator = {
      ...note,
      version: 1 as const,
      total_sentences: 5,
      exact: "pan",
      prefix: "pan.\n",
      suffix: ".",
    };
    expect(fromContentNoteTextRange(source, locator, "r1")).toEqual(selection);
    expect(() => fromContentNoteTextRange(source, locator, "r2")).toThrow(
      RangeError,
    );
    expect(() =>
      fromContentNoteTextRange(source, { ...locator, prefix: "🍞 " }, "r1"),
    ).toThrow(RangeError);
  });

  it("keeps the original decomposed text and makes unsupported prose inert", () => {
    const text = "Cafe\u0301 and café.";
    const input = { text, revision: "r1", highlightSet: new Set(["café"]) };
    const spans = buildReadingSentenceSpans({
      ...input,
      learningLanguage: "en",
    });
    expect(spans.map((s) => s.text).join("")).toBe(text);
    expect(
      spans
        .filter((s) => s.variant === "vocab")
        .map((s) => [s.start, s.end, s.lookupText]),
    ).toEqual([
      [0, 5, "café"],
      [10, 14, "café"],
    ]);
    const unsupported = buildReadingSentenceSpans({
      ...input,
      learningLanguage: null,
    });
    expect(unsupported.map((s) => s.text).join("")).toBe(text);
    expect(
      unsupported.every((s) => s.variant === "plain" && !s.lookupText),
    ).toBe(true);
  });
});
