/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ReviewActivityItem,
  ReviewActivityMode,
} from "@lumoralingo/shared";
import { useReviewActivityTracker } from "./useReviewActivityTracker";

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

vi.mock("../utils/analyticsTracker", () => analyticsMocks);

const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("useReviewActivityTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-23T00:00:00.000Z"));
    setVisibility("visible");
    vi.clearAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(window, "lumoraDesktop", {
      configurable: true,
      value: undefined,
    });
    vi.useRealTimers();
  });

  it("flushes heartbeat, item-change, hidden, and unmount deltas without counting hidden time", async () => {
    const hook = renderHook(
      ({ itemId, mode }: { itemId: string | null; mode: "due" | "random" }) =>
        useReviewActivityTracker({
          item: itemId ? sentenceItem(itemId, mode) : null,
        }),
      {
        initialProps: {
          itemId: "101",
          mode: "due",
        } as { itemId: string | null; mode: "due" | "random" },
      },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event_name: "review_active_delta",
        content_id: "101",
        duration_ms: 5_000,
        source_id: "epub:book:101",
        attributes: expect.objectContaining({
          review_kind: "sentence",
          review_mode: "due",
          review_item_id: "101",
          source_type: "epub",
          source_id: "epub:book:101",
          flush_reason: "heartbeat",
        }),
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      hook.rerender({ itemId: "102", mode: "random" });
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
      await vi.advanceTimersByTimeAsync(2_000);
      setVisibility("hidden");
    });
    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content_id: "102",
        duration_ms: 2_000,
        attributes: expect.objectContaining({
          review_mode: "random",
          flush_reason: "hidden",
          foreground: false,
        }),
      }),
    );

    const eventCountWhileHidden = analyticsMocks.trackEvent.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      setVisibility("visible");
      await vi.advanceTimersByTimeAsync(500);
      hook.unmount();
      await Promise.resolve();
    });

    expect(analyticsMocks.trackEvent).toHaveBeenCalledTimes(
      eventCountWhileHidden + 1,
    );
    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content_id: "102",
        duration_ms: 500,
        attributes: expect.objectContaining({
          flush_reason: "unmount",
          foreground: true,
        }),
      }),
    );
    expect(analyticsMocks.flushAnalyticsTrackerNow).toHaveBeenCalled();
  });

  it("uses desktop authority and flushes before packaged page hide", async () => {
    Object.defineProperty(window, "lumoraDesktop", {
      configurable: true,
      value: {},
    });
    const hook = renderHook(() =>
      useReviewActivityTracker({ item: sentenceItem("101", "due") }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_250);
      window.dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });

    expect(analyticsMocks.trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: "desktop",
        duration_ms: 1_250,
        attributes: expect.objectContaining({
          flush_reason: "hidden",
          foreground: false,
        }),
      }),
    );
    hook.unmount();
  });

  it("refreshes the idle window from route-owned pointer interaction", async () => {
    renderHook(() =>
      useReviewActivityTracker({ item: sentenceItem("101", "due") }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(55_000);
      document.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(10_000);
    });

    const totalDuration = analyticsMocks.trackEvent.mock.calls.reduce(
      (total, [event]) => total + Number(event.duration_ms || 0),
      0,
    );
    expect(totalDuration).toBe(65_000);
  });
});
