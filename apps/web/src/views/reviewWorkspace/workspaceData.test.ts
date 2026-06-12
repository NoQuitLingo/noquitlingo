import { describe, expect, it } from "vitest";

import {
  EMPTY_REVIEW_WORKSPACE_DATA,
  buildReadingReviewHref,
  buildReviewLaunchHref,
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

  it("builds review routes without confusing tab switches and launches", () => {
    const data = mergeReviewWorkspaceData({
      reading: {
        dueCount: 1,
        totalCount: 1,
        items: [
          {
            id: 12,
            title: "Chapter 1",
            content_scope_id: "epub:book one:0",
            current_stage: 2,
            next_due_at: "2026-06-12T00:00:00Z",
          },
        ],
      },
    });

    expect(buildReviewWorkspaceTabHref("reading")).toBe(
      "/review?tab=reading",
    );
    expect(buildReviewLaunchHref("reading", data)).toBe(
      "/reading?source_id=epub%3Abook%20one%3A0&review_item_id=12&review_mode=content_review",
    );
  });

  it("keeps empty article and podcast launch fallbacks inside the review workspace", () => {
    const data = mergeReviewWorkspaceData({
      sentence: { dueCount: 3, items: [] },
      reading: { dueCount: 0, totalCount: 4, items: [] },
      podcast: { dueCount: 0, totalCount: 2, items: [] },
    });

    expect(buildReviewLaunchHref("reading", data)).toBe("/review?tab=reading");
    expect(buildReviewLaunchHref("podcast", data)).toBe("/review?tab=podcast");
  });

  it("builds the existing reading content-review route", () => {
    expect(
      buildReadingReviewHref({
        id: 12,
        title: "Chapter 1",
        content_scope_id: "epub:book one:0",
        current_stage: 2,
        next_due_at: "2026-06-12T00:00:00Z",
      }),
    ).toBe(
      "/reading?source_id=epub%3Abook%20one%3A0&review_item_id=12&review_mode=content_review",
    );
  });
});
