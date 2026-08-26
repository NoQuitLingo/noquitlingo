import React from "react";
import { act, cleanup, render } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useMobileReviewQueue } from "./useMobileReviewQueue";

const mocks = vi.hoisted(() => ({
  reviewOptions: [] as Array<{
    onAnswerAccepted?: (event: Record<string, unknown>) => void;
  }>,
  activityOptions: [] as Array<Record<string, unknown>>,
  recordInteraction: vi.fn(),
  trackEvent: vi.fn(),
}));

vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  useReviewQueue: (options: {
    onAnswerAccepted?: (event: Record<string, unknown>) => void;
  }) => {
    mocks.reviewOptions.push(options);
    return {
      currentItem: {
        id: 101,
        source_id: "epub:book:4",
        source_type: "epub",
      },
      isRandomMode: true,
      handleAction: vi.fn(),
    };
  },
}));

vi.mock("./useMobileReviewActivityTracker", () => ({
  useMobileReviewActivityTracker: (options: Record<string, unknown>) => {
    mocks.activityOptions.push(options);
    return { recordInteraction: mocks.recordInteraction };
  },
}));

vi.mock("../../../utils/analyticsTracker", () => ({
  trackEvent: mocks.trackEvent,
}));

describe("useMobileReviewQueue active-time cutover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reviewOptions.length = 0;
    mocks.activityOptions.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it("tracks random items and keeps answer latency out of study-time duration", () => {
    const onAnswerAccepted = vi.fn();
    let result!: ReturnType<typeof useMobileReviewQueue>;

    function Harness() {
      result = useMobileReviewQueue({ onAnswerAccepted });
      return React.createElement("MobileReviewQueueHarness");
    }

    render(<Harness />);

    expect(mocks.activityOptions.at(-1)).toEqual({
      item: {
        reviewKind: "sentence",
        reviewItemId: "101",
        reviewMode: "random",
        sourceType: "epub",
        sourceId: "epub:book:4",
      },
      enabled: true,
    });
    expect(result.recordReviewInteraction).toBe(mocks.recordInteraction);

    act(() => {
      mocks.reviewOptions.at(-1)?.onAnswerAccepted?.({
        kind: "answer",
        action: "remembered",
        durationMs: 4_200,
        result: {
          item_id: 101,
          rating: "Good",
          transition_id: 7,
        },
      });
    });

    expect(mocks.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: "review_submit",
        event_version: 2,
        content_id: "101",
        attributes: expect.objectContaining({
          answer_latency_ms: 4_200,
          timing_authority: "review_active_v2",
        }),
      }),
    );
    expect(mocks.trackEvent.mock.calls[0]?.[0]).not.toHaveProperty(
      "duration_ms",
    );
    expect(onAnswerAccepted).toHaveBeenCalledOnce();
  });
});
