import { describe, expect, it } from "vitest";

import {
  WordbookMatcher,
  canonicalizeWordbookEntry,
  matchWordbookPhrases,
} from "./wordbookMatcher";

describe("WordbookMatcher", () => {
  it("shares the backend Unicode, whitespace, and apostrophe contract", () => {
    expect(canonicalizeWordbookEntry("  Take\tCARE  of ")).toBe("take care of");
    expect(canonicalizeWordbookEntry("Don’t")).toBe("don't");
    expect(canonicalizeWordbookEntry("CAFÉ")).toBe("café");
  });

  it("matches words and complete phrases without decomposing phrases", () => {
    const matcher = new WordbookMatcher({
      words: ["care", "rock'n'roll"],
      phrases: ["take care of"],
    });
    const result = matcher.match("Take  care of rock’n’roll.");
    expect([...result.words]).toEqual(["care", "rock'n'roll"]);
    expect([...result.phrases]).toEqual(["take care of"]);
  });

  it("never matches an ASCII prefix of an accented word", () => {
    const matcher = new WordbookMatcher({
      words: ["ni", "caf", "café"],
      phrases: [],
    });
    expect([...matcher.match("niño CAFE\u0301").words]).toEqual(["café"]);
  });

  it("keeps hyphen variants distinct", () => {
    const matcher = new WordbookMatcher({ words: ["well-being"], phrases: [] });
    expect(matcher.match("well-being").words.has("well-being")).toBe(true);
    expect(matcher.match("well–being").words.size).toBe(0);
  });

  it("matches a stable phrase set through the shared trie", () => {
    const phrases = new Set(["take care of", "look forward to"]);
    expect([...matchWordbookPhrases("I look forward to it.", phrases)]).toEqual(
      ["look forward to"],
    );
  });
});
