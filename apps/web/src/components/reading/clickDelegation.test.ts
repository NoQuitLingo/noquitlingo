import { describe, expect, it } from "vitest";

import { resolveReadingClickAction } from "./clickDelegation";

describe("resolveReadingClickAction", () => {
  it("rejects Han lookup targets", () => {
    const target = {
      dataset: {
        word: "乙丙",
        sentence: "甲，乙丙，丁",
      },
      parentElement: null,
    };

    expect(resolveReadingClickAction(target, null)).toBeNull();
  });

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

  it("resolves lookup metadata from the nearest rich-text ancestor", () => {
    const wordElement = {
      dataset: {
        word: "chatgpt",
        sentence: "使用ChatGPT生成",
      },
      parentElement: null,
    };
    const formattedChild = {
      dataset: {},
      parentElement: wordElement,
    };

    expect(resolveReadingClickAction(formattedChild, null)).toEqual({
      type: "word",
      word: "chatgpt",
      sentence: "使用ChatGPT生成",
      keyWord: undefined,
    });
  });
});
