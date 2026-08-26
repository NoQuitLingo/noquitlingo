import React from "react";
import { AppState, type AppStateStatus } from "react-native";
import { act, cleanup, render } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ReviewActivityItem,
  ReviewActivityMode,
} from "@lumoralingo/shared";
import { useMobileReviewActivityTracker } from "./useMobileReviewActivityTracker";

const sentenceItem = (
  reviewItemId: string,
  reviewMode: ReviewActivityMode,
): ReviewActivityItem => ({
  reviewKind: "sentence",
  reviewItemId,
  reviewMode,
  sourceType: "epub",
  sourceId: `epub:book:${reviewItemId}`,
});

const analyticsMocks = vi.hoisted(() => ({
  flushAnalyticsTrackerNow: vi.fn(async () => undefined),
  trackEvent: vi.fn(),
}));

vi.mock("../../../utils/analyticsTracker", () => analyticsMocks);

describe("useMobileReviewActivityTracker", () => {
  let appStateListener: ((state: AppStateStatus) => void) | null = null;
  const removeSubscription = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-23T00:00:00.000Z"));
    vi.clearAllMocks();
    appStateListener = null;
    vi.spyOn(AppState, "addEventListener").mockImplementation(
      (_event, listener) => {
        appStateListener = listener;
        return { remove: removeSubscription };
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("flushes background and unmount deltas without counting the inactive gap", async () => {
    function Harness({
      itemId,
      mode,
    }: {
      itemId: string;
      mode: "due" | "random";
    }) {
      useMobileReviewActivityTracker({ item: sentenceItem(itemId, mode) });
      return React.createElement("ReviewActivityHarness");
    }

    const view = render(<Harness itemId="101" mode="due" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
      appStateListener?.("background");
      await Promise.resolve();
    });

    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: "mobile",
        source_id: "epub:book:101",
        content_id: "101",
        duration_ms: 3_000,
        attributes: expect.objectContaining({
          review_kind: "sentence",
          review_item_id: "101",
          source_type: "epub",
          source_id: "epub:book:101",
          flush_reason: "background",
          foreground: false,
        }),
      }),
    );

    const eventCountWhileBackground =
      analyticsMocks.trackEvent.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      appStateListener?.("active");
      await vi.advanceTimersByTimeAsync(1_000);
      view.unmount();
      await Promise.resolve();
    });

    expect(analyticsMocks.trackEvent).toHaveBeenCalledTimes(
      eventCountWhileBackground + 1,
    );
    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content_id: "101",
        duration_ms: 1_000,
        attributes: expect.objectContaining({
          flush_reason: "unmount",
          foreground: true,
        }),
      }),
    );
    expect(removeSubscription).toHaveBeenCalledOnce();
    expect(analyticsMocks.flushAnalyticsTrackerNow).toHaveBeenCalled();
  });

  it("attributes item transitions to the old item and starts random review", async () => {
    function Harness({
      itemId,
      mode,
    }: {
      itemId: string;
      mode: "due" | "random";
    }) {
      useMobileReviewActivityTracker({ item: sentenceItem(itemId, mode) });
      return React.createElement("ReviewActivityHarness");
    }

    const view = render(<Harness itemId="101" mode="due" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      view.rerender(<Harness itemId="202" mode="random" />);
      await Promise.resolve();
    });

    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content_id: "101",
        duration_ms: 2_000,
        attributes: expect.objectContaining({
          flush_reason: "item_change",
        }),
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      view.unmount();
      await Promise.resolve();
    });
    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content_id: "202",
        duration_ms: 1_000,
        attributes: expect.objectContaining({
          review_mode: "random",
        }),
      }),
    );
  });
});
