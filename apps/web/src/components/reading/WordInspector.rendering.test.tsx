// @vitest-environment jsdom

import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let dictionaryRenderCount = 0;

vi.mock("../aui/DictionaryResults", () => ({
  default: () => {
    dictionaryRenderCount += 1;
    return <div>Dictionary result</div>;
  },
}));

vi.mock("../../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));

import WordInspector from "./WordInspector";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  dictionaryRenderCount = 0;
});

describe("WordInspector render isolation", () => {
  it("does not rebuild dictionary results for every explanation chunk", () => {
    const props = {
      selectedWord: "speculation",
      inspectorData: {
        found: true,
        sources: [
          {
            sourceId: "test",
            displayName: "Test Dictionary",
            found: true,
            entries: [{ headword: "speculation" }],
          },
        ],
      },
      isInspecting: false,
      onClose: vi.fn(),
      onPlayAudio: vi.fn(),
      onMarkAsKnown: vi.fn(),
      onLookupTerm: vi.fn(),
      currentSentenceContext: "Speculation mounted.",
    };

    const { rerender } = render(
      <WordInspector {...props} contextExplanation="First chunk" />,
    );

    expect(dictionaryRenderCount).toBe(1);

    rerender(
      <WordInspector
        {...props}
        contextExplanation="First chunk and second chunk"
      />,
    );

    expect(dictionaryRenderCount).toBe(1);
  });
});
