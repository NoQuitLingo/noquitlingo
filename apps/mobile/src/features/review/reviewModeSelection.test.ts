import { describe, expect, it } from "vitest";

import {
  getFirstDueReviewMode,
  isAllReviewQueuesEmpty,
  normalizeReviewTab,
  selectReviewMode,
  type ReviewDueCounts,
} from "./reviewModeSelection";

const due = (
  sentence: number,
  reading: number,
  podcast: number,
): ReviewDueCounts => ({ sentence, reading, podcast });

describe("normalizeReviewTab", () => {
  it("maps known tabs and the article alias", () => {
    expect(normalizeReviewTab("sentence")).toBe("sentence");
    expect(normalizeReviewTab("reading")).toBe("reading");
    expect(normalizeReviewTab("article")).toBe("reading");
    expect(normalizeReviewTab("podcast")).toBe("podcast");
  });

  it("returns null for unknown or missing tabs", () => {
    expect(normalizeReviewTab(undefined)).toBeNull();
    expect(normalizeReviewTab(null)).toBeNull();
    expect(normalizeReviewTab("weak-points")).toBeNull();
  });
});

describe("getFirstDueReviewMode", () => {
  it("prefers sentence, then reading, then podcast", () => {
    expect(getFirstDueReviewMode(due(1, 1, 1))).toBe("sentence");
    expect(getFirstDueReviewMode(due(0, 1, 1))).toBe("reading");
    expect(getFirstDueReviewMode(due(0, 0, 1))).toBe("podcast");
    expect(getFirstDueReviewMode(due(0, 0, 0))).toBeNull();
  });
});

describe("isAllReviewQueuesEmpty", () => {
  it("is true only when every queue has no due items", () => {
    expect(isAllReviewQueuesEmpty(due(0, 0, 0))).toBe(true);
    expect(isAllReviewQueuesEmpty(due(0, 2, 0))).toBe(false);
  });
});

describe("selectReviewMode", () => {
  it("shows the empty state (null) when all queues are empty even with a tab", () => {
    expect(selectReviewMode(due(0, 0, 0), "podcast", "reading")).toBeNull();
  });

  it("prefers the URL tab over recent and first-due", () => {
    expect(selectReviewMode(due(1, 1, 1), "podcast", "reading")).toBe(
      "podcast",
    );
  });

  it("honors an explicit tab even when that mode has nothing due", () => {
    expect(selectReviewMode(due(1, 0, 0), "podcast", null)).toBe("podcast");
  });

  it("falls back to the recently used mode when there is no tab", () => {
    expect(selectReviewMode(due(1, 1, 1), null, "reading")).toBe("reading");
  });

  it("falls back to the first due mode when there is no tab or recent mode", () => {
    expect(selectReviewMode(due(0, 1, 1), null, null)).toBe("reading");
  });
});
