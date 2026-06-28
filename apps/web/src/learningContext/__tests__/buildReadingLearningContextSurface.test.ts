import { describe, expect, it } from "vitest";
import type { ReadingLearningContextFocus } from "@lumoralingo/shared";

import { buildReadingLearningContextSurface } from "../buildReadingLearningContextSurface";

describe("buildReadingLearningContextSurface", () => {
  it("builds context around visible range and selected lookup", () => {
    const surface = buildReadingLearningContextSurface({
      article: {
        id: "article-1",
        title: "Demo Article",
        sentence_count: 30,
        full_text: "should not appear",
        metadata: {
          filename: "demo.epub",
          rawHtml: "<p>should not appear</p>",
        },
        blocks: [
          {
            type: "paragraph",
            sentences: Array.from(
              { length: 30 },
              (_, index) => `Sentence ${index} with context.`,
            ),
          },
        ],
      } as never,
      visibleRange: { start: 12, end: 18 },
      selectedLookup: {
        term: "stumbled",
        sentenceIndex: 14,
        sentenceText: "Sentence 14 with context.",
      },
    });

    expect(surface?.kind).toBe("reading");
    expect(surface?.resource?.id).toBe("article-1");
    expect(surface?.focus?.type).toBe("reading");
    if (surface?.focus?.type !== "reading") {
      throw new Error("Expected reading focus");
    }
    const focus = surface.focus as ReadingLearningContextFocus;
    expect(focus.visibleRange).toEqual({ start: 12, end: 18 });
    expect(focus.sentences.length).toBeLessThanOrEqual(10);
    expect(focus.selectedLookup?.term).toBe("stumbled");
    expect(focus.currentSentence?.index).toBe(14);
    expect(JSON.stringify(surface).toLowerCase()).not.toContain("full_text");
    expect(JSON.stringify(surface).toLowerCase()).not.toContain("rawhtml");
  });
});
