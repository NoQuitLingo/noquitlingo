import { describe, expect, it } from "vitest";

import {
  deriveVisualReadingCardState,
  getVisualReadingProgressInfo,
  sortVisualReadingItems,
} from "./visualReadingState";

describe("visualReadingState", () => {
  it("derives continue progress with native page labels", () => {
    const item = {
      id: "comic-id",
      title: "Comic",
      page_count: 4,
      progress: {
        anchor: { kind: "page" as const, index: 1 },
        updated_at: "2026-05-05T09:30:00Z",
      },
    };

    expect(deriveVisualReadingCardState(item)).toBe("continue");
    expect(getVisualReadingProgressInfo(item)).toEqual({
      label: "Page 2/4",
      percent: 50,
      index: 1,
      pageCount: 4,
    });
  });

  it("keeps completed comics completed even when reread progress moves backward", () => {
    expect(
      deriveVisualReadingCardState({
        id: "comic-id",
        page_count: 4,
        progress: {
          anchor: { kind: "page" as const, index: 1 },
          is_completed: true,
          completed_at: "2026-05-05T09:31:00Z",
          updated_at: "2026-05-05T09:32:00Z",
        },
      }),
    ).toBe("completed");
  });

  it("sorts resume-first, then new, completed, and problem items", () => {
    const sorted = sortVisualReadingItems([
      { id: "bad", title: "Bad", page_count: 0, metadata: { error: "not zip" } },
      {
        id: "done",
        title: "Done",
        page_count: 5,
        progress: { anchor: { kind: "page" as const, index: 4 }, is_completed: true },
      },
      { id: "new", title: "Alpha", page_count: 5 },
      {
        id: "continue-old",
        title: "Old",
        page_count: 5,
        progress: {
          anchor: { kind: "page" as const, index: 1 },
          updated_at: "2026-05-04T09:30:00Z",
        },
      },
      {
        id: "continue-new",
        title: "Newer",
        page_count: 5,
        progress: {
          anchor: { kind: "page" as const, index: 2 },
          updated_at: "2026-05-05T09:30:00Z",
        },
      },
    ]).map((item) => item.id);

    expect(sorted).toEqual(["continue-new", "continue-old", "new", "done", "bad"]);
  });
});
