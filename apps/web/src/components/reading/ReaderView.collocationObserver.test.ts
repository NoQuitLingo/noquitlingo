// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { collectSentenceElementsFromAddedNodes } from "./ReaderView";

describe("collectSentenceElementsFromAddedNodes", () => {
  it("includes added nodes that are sentence elements", () => {
    const sentence = document.createElement("span");
    sentence.dataset.sentenceText = "Direct sentence.";

    expect(collectSentenceElementsFromAddedNodes([sentence])).toEqual([sentence]);
  });

  it("includes sentence elements inside added subtrees", () => {
    const wrapper = document.createElement("div");
    const sentence = document.createElement("span");
    sentence.dataset.sentenceText = "Nested sentence.";
    wrapper.append(sentence);

    expect(collectSentenceElementsFromAddedNodes([wrapper])).toEqual([sentence]);
  });
});
