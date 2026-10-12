import { describe, expect, it } from "vitest";

import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import { buildNativePunctuationFlexLayoutUnits } from "./punctuationFlexLayout";

const layout = (text: string, highlights: string[] = []) => {
  const spans = buildNativeSentenceTokenSpans({
    text,
    studyPhraseSet: new Set(highlights),
    preserveWordBoundaries: true,
  });
  const units = buildNativePunctuationFlexLayoutUnits(spans);
  const flattened = units.flatMap((unit) => unit.spans);
  expect(flattened).toHaveLength(spans.length);
  flattened.forEach((span, index) => expect(span).toBe(spans[index]));
  return units.map((unit) => unit.spans.map((span) => span.text).join(""));
};

describe("buildNativePunctuationFlexLayoutUnits", () => {
  it("keeps the terminal period with its word without merging a sentence", () => {
    const text =
      "After the connection returned, the reader checked the saved result.";
    const units = layout(text);
    expect(units.join("")).toBe(text);
    expect(units.at(-1)).toBe("result.");
    expect(units).toContain("returned,");
    expect(units).toContain("checked");
  });

  it("keeps opening and repeated closing punctuation with adjacent phrase tokens", () => {
    expect(
      layout("The “(careful reader!)” returned.", ["careful reader"]),
    ).toEqual(["The", " ", "“(careful", " ", "reader!)”", " ", "returned."]);
  });

  it("never groups across an explicit hard break", () => {
    const spans = buildNativeSentenceTokenSpans({ text: "result. next" });
    const period = spans.findIndex((span) => span.text === ".");
    const hardBreak = {
      key: "break",
      text: "\n",
      variant: "plain" as const,
      hardBreak: true,
    };
    const units = buildNativePunctuationFlexLayoutUnits([
      ...spans.slice(0, period),
      hardBreak,
      ...spans.slice(period),
    ]);
    expect(units.find((unit) => unit.spans.includes(hardBreak))?.spans).toEqual(
      [hardBreak],
    );
    expect(units[0].spans.map((span) => span.text).join("")).toBe("result");
  });
});
