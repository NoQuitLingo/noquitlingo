import { describe, expect, it } from "vitest";
import { prepareStandaloneLookup } from "./standaloneLookup";

describe("standalone lookup input", () => {
  it.each([
    ["hello", "hello", "dictionary"],
    ["don't", "don't", "dictionary"],
    ["state-of-the-art", "state-of-the-art", "dictionary"],
    ["  take\n it\tfor granted  ", "take it for granted", "explain"],
    ["in\u00a0spite of", "in spite of", "explain"],
  ])(
    "routes %j without splitting contractions/compounds",
    (input, text, mode) => {
      expect(prepareStandaloneLookup(input)).toEqual({ ok: true, text, mode });
    },
  );

  it("rejects empty/oversized input and counts Unicode scalars consistently", () => {
    expect(prepareStandaloneLookup(" \n\t")).toEqual({
      ok: false,
      code: "empty",
    });
    expect(prepareStandaloneLookup("a".repeat(2_001))).toEqual({
      ok: false,
      code: "too-long",
    });
    const boundary = "😀".repeat(2_000);
    expect(prepareStandaloneLookup(boundary)).toEqual({
      ok: true,
      text: boundary,
      mode: "dictionary",
    });
  });
});
