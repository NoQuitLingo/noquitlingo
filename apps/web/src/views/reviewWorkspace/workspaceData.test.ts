import { describe, expect, it } from "vitest";

import {
  EMPTY_REVIEW_WORKSPACE_DATA,
  buildReviewWorkspaceTabHref,
  getFirstDueMode,
  isReviewWorkspaceEmpty,
  mergeReviewWorkspaceData,
  normalizeReviewTab,
  selectReviewWorkspaceMode,
} from "./workspaceData";

describe("review workspace data", () => {
  it("normalizes supported review tabs", () => {
    expect(normalizeReviewTab("sentence")).toBe("sentence");
    expect(normalizeReviewTab("reading")).toBe("reading");
    expect(normalizeReviewTab("article")).toBe("reading");
    expect(normalizeReviewTab("podcast")).toBe("podcast");
    expect(normalizeReviewTab("stats")).toBeNull();
    expect(normalizeReviewTab(null)).toBeNull();
  });

  it("selects url tab before recent mode and due fallback", () => {
    const data = mergeReviewWorkspaceData({
      sentence: { dueCount: 2, items: [] },
      reading: { dueCount: 1, totalCount: 1, items: [] },
    });

    expect(selectReviewWorkspaceMode(data, "podcast", "sentence")).toBe(
      "podcast",
    );
    expect(selectReviewWorkspaceMode(data, null, "reading")).toBe("reading");
    expect(selectReviewWorkspaceMode(data, null, null)).toBe("sentence");
  });

  it("returns null when all queues are empty", () => {
    expect(getFirstDueMode(EMPTY_REVIEW_WORKSPACE_DATA)).toBeNull();
    expect(isReviewWorkspaceEmpty(EMPTY_REVIEW_WORKSPACE_DATA)).toBe(true);
    expect(
      selectReviewWorkspaceMode(EMPTY_REVIEW_WORKSPACE_DATA, "reading", null),
    ).toBeNull();
  });

  it("builds tab destinations inside the review workspace", () => {
    expect(buildReviewWorkspaceTabHref("reading")).toBe("/review?tab=reading");
    expect(buildReviewWorkspaceTabHref("podcast")).toBe("/review?tab=podcast");
  });
});
