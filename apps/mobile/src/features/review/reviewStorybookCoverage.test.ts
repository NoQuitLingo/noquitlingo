import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readSource = (relativePath: string) =>
  readFileSync(join(process.cwd(), relativePath), "utf8");

describe("mobile review Storybook coverage", () => {
  it("keeps sentence review stories on extracted presentational components", () => {
    const story = readSource("src/storybook/patterns/SentenceReview.stories.tsx");

    expect(story).toContain("SentenceReviewCard");
    expect(story).toContain("SentenceReviewActions");
    expect(story).toContain("SentenceReviewEmptyState");
    expect(story).toContain("HighlightedSentenceCard");
    expect(story).toContain("ContextAndHelpPanel");
    expect(story).toContain("RatingActionBar");
    expect(story).toContain("EmptyQueue");
  });

  it("keeps podcast review stories on extracted presentational components", () => {
    const story = readSource("src/storybook/patterns/PodcastReview.stories.tsx");

    expect(story).toContain("PodcastReviewSignalCard");
    expect(story).toContain("PodcastReviewCompleteCard");
    expect(story).toContain("HiddenAnswer");
    expect(story).toContain("RevealedSentenceContext");
    expect(story).toContain("CompletionState");
  });
});
