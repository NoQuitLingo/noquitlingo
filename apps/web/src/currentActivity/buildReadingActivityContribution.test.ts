import { describe, expect, it, vi } from "vitest";
import {
  buildReadingActivityContribution,
  collectReadingSentences,
} from "./buildReadingActivityContribution";

describe("Reading activity immutable preparation", () => {
  it("does not renormalize a whole book on visibility or lookup changes", () => {
    const text = vi.fn((index: number) => `Sentence ${index}.`);
    const article = {
      id: "book",
      title: "Book",
      sentences: Array.from({ length: 1000 }, (_, index) => ({
        get text() {
          return text(index);
        },
      })),
    };
    const first = buildReadingActivityContribution({
      article,
      visibleRange: { start: 0, end: 4 },
    });
    text.mockClear();
    const next = buildReadingActivityContribution({
      article,
      visibleRange: { start: 20, end: 24 },
    });
    expect(text).not.toHaveBeenCalled();
    expect(next?.state).toMatchObject({
      currentSentence: { index: 20, text: "Sentence 20." },
    });
    expect(next).not.toBe(first);
    buildReadingActivityContribution({
      article: { ...article, sentences: [...article.sentences] },
    });
    expect(text).toHaveBeenCalledTimes(1000);
  });

  it("does not expose the prepared sentence array to mutable consumers", () => {
    const article = {
      id: "book",
      title: "Book",
      blocks: [{ sentences: ["One.", "Two."] }],
    };
    const returned = collectReadingSentences(article);
    returned[0] = "Changed.";
    expect(
      buildReadingActivityContribution({
        article,
        visibleRange: { start: 0, end: 1 },
      })?.state,
    ).toMatchObject({ currentSentence: { text: "One." } });
  });
});
