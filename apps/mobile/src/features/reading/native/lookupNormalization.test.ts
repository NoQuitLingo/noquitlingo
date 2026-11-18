import { describe, expect, it, vi } from "vitest";
import {
  getNormalizedKnownLookupWords,
  normalizeNativeLookupText,
} from "./lookupNormalization";

describe("native late-lookup normalization", () => {
  it("normalizes whitespace and case without changing punctuation or apostrophe aliases", () => {
    const words = getNormalizedKnownLookupWords(
      new Set([
        " FOCUS\n ON ",
        "focus on",
        " DON’T  PANIC ",
        "“Alert!”",
        " Déjà\tVU ",
        " ",
      ]),
    );
    expect([...words]).toEqual([
      "focus on",
      "don’t panic",
      "“alert!”",
      "déjà vu",
    ]);
    expect(words.has("don't panic")).toBe(false);
    expect(words.has("alert")).toBe(false);
    expect(normalizeNativeLookupText(" FOCUS\n ON ")).toBe("focus on");
  });

  it("scans each immutable snapshot once across paragraph consumers", () => {
    const source = new Set(
      Array.from({ length: 5000 }, (_, index) => `WORD ${index}`),
    );
    const scan = vi.spyOn(source, "forEach");
    const first = getNormalizedKnownLookupWords(source);
    for (let index = 0; index < 20; index++)
      expect(getNormalizedKnownLookupWords(source)).toBe(first);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(first.size).toBe(5000);
  });

  it("invalidates on replacement without changing the older snapshot", () => {
    const previous = new Set(["focus on"]);
    const next = new Set(["clarity"]);
    const first = getNormalizedKnownLookupWords(previous);
    const second = getNormalizedKnownLookupWords(next);
    expect(second).not.toBe(first);
    expect(second.has("focus on")).toBe(false);
    expect(second.has("clarity")).toBe(true);
    expect(first.has("focus on")).toBe(true);
  });

  it("shares a stable empty result when vocabulary is unavailable", () => {
    expect(getNormalizedKnownLookupWords(undefined)).toBe(
      getNormalizedKnownLookupWords(undefined),
    );
    expect(getNormalizedKnownLookupWords(undefined).size).toBe(0);
  });
});
