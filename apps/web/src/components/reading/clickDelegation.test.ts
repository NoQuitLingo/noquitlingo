import { describe, expect, it } from "vitest";

import { resolveReadingClickAction } from "./clickDelegation";

describe("resolveReadingClickAction", () => {
  it("keeps the collocation key word when delegating a word click", () => {
    const target = {
      dataset: {
        word: "held the world to ransom",
        sentence:
          "IN 1973 a club of Arab petrostates held the world to ransom by halting crude-oil exports to countries they accused of supporting Israel.",
        keyWord: "ransom",
        collocation: "true",
      },
      parentElement: null,
    };

    expect(resolveReadingClickAction(target, null)).toEqual({
      type: "word",
      word: "held the world to ransom",
      sentence:
        "IN 1973 a club of Arab petrostates held the world to ransom by halting crude-oil exports to countries they accused of supporting Israel.",
      keyWord: "ransom",
    });
  });
});
