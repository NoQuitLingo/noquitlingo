import { describe, expect, it } from "vitest";

import {
  buildVisualReadingActivityRequest,
  deriveVisualReadingCardState,
  getVisualReadingProblemText,
  getVisualReadingProgressInfo,
  normalizeVisualPages,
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

  it("uses canonical Comic page refs ahead of divergent compatibility blocks", () => {
    expect(
      normalizeVisualPages({
        metadata: {
          page_refs: [
            {
              index: 0,
              asset_path: "canonical/pages/0",
              thumbnail_asset_path: "canonical/page-thumbnails/v1/0",
              width: 1200,
              height: 1800,
            },
            {
              index: 1,
              asset_path: "canonical/pages/1",
              width: 1200,
              height: 1800,
            },
          ],
        },
        blocks: [
          {
            type: "image",
            page_index: 0,
            image_path: "compatibility/pages/0",
          },
        ],
      }),
    ).toEqual([
      {
        index: 0,
        assetPath: "canonical/pages/0",
        thumbnailAssetPath: "canonical/page-thumbnails/v1/0",
        width: 1200,
        height: 1800,
        alt: "Page 1",
      },
      {
        index: 1,
        assetPath: "canonical/pages/1",
        width: 1200,
        height: 1800,
        alt: "Page 2",
      },
    ]);
  });

  it("uses PDF image blocks only when page refs contain no usable assets", () => {
    expect(
      normalizeVisualPages({
        metadata: {
          page_refs: [{ index: 0, asset_path: "" }],
        },
        blocks: [
          {
            type: "text",
            page_index: 0,
            image_path: "ignored/text-block",
          },
          {
            type: "image",
            page_index: 2,
            image_path: "compatibility/pages/2",
            image_width: 800,
            image_height: 1000,
            alt: "Compatibility page",
          },
        ],
      }),
    ).toEqual([
      {
        index: 2,
        assetPath: "compatibility/pages/2",
        width: 800,
        height: 1000,
        alt: "Compatibility page",
      },
    ]);
  });

  it("builds the retained Comic reading-activity contract", () => {
    expect(
      buildVisualReadingActivityRequest({
        sourceType: "comic",
        sourceId: "comic:comic-id:0",
        localDate: "2026-04-30",
        activeSecondsDelta: 30,
      }),
    ).toEqual({
      source_type: "comic",
      source_id: "comic:comic-id:0",
      mode: "reading",
      local_date: "2026-04-30",
      active_seconds_delta: 30,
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

  it("does not expose archive or provider details in problem copy", () => {
    expect(
      getVisualReadingProblemText({
        id: "bad",
        page_count: 0,
        metadata: {
          problem_label: "C:\\private\\book.cbr: provider failed",
          error: "secret implementation detail",
        },
      }),
    ).toBe("This file couldn't be read.");
  });

  it("sorts resume-first, then new, completed, and problem items", () => {
    const sorted = sortVisualReadingItems([
      {
        id: "bad",
        title: "Bad",
        page_count: 0,
        metadata: { error: "not zip" },
      },
      {
        id: "done",
        title: "Done",
        page_count: 5,
        progress: {
          anchor: { kind: "page" as const, index: 4 },
          is_completed: true,
        },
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

    expect(sorted).toEqual([
      "continue-new",
      "continue-old",
      "new",
      "done",
      "bad",
    ]);
  });
});
