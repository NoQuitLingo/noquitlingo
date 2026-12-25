/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyticsApi, authService } from "@noquitlingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import {
  registerReviewActivity,
  type SavedReviewActivity,
} from "@noquitlingo/shared/local-data";
import type {
  ReviewActivityItem,
  ReviewActivityMode,
} from "@noquitlingo/shared";
import {
  createWebLocalFixture,
  type WebLocalFixture,
} from "../test/localDataFixture";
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
let cache: ClientReadCache, business: WebLocalFixture;
async function savedEvents() {
  return (
    await (
      await business.runtime.context()
    ).query({ collection: "activity-events", parent: "review", limit: 50 })
  ).records
    .map((row) => row.value as unknown as SavedReviewActivity)
    .sort((a, b) => a.event.occurred_at.localeCompare(b.event.occurred_at));
}
const savedCount = async (count: number, flush: () => Promise<void>) => {
  // Drain the actual tracker writer, not a fake-timer polling loop.
  await act(async () => {
    await flush();
  });
  expect(await savedEvents()).toHaveLength(count);
};

beforeEach(async () => {
  vi.clearAllMocks();
  setVisibility("visible");
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://review.test", "review-account"));
  authService.setSessionScope(cache.getScope());
  business = await createWebLocalFixture(cache);
  business.runtime.setAvailable(false);
  registerReviewActivity(business.runtime);
  vi.spyOn(analyticsApi, "batchEvents").mockResolvedValue({
    accepted: 1,
    deduped: 0,
    rejected: 0,
    errors: [],
  });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-23T00:00:00.000Z"));
});
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  business.dispose();
  cache.dispose();
  authService.setSessionScope(null);
  Object.defineProperty(window, "noQuitLingoDesktop", {
    configurable: true,
    value: undefined,
  });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useReviewActivityTracker", () => {
  it("commits heartbeat, item-change, hidden and unmount receipts without counting hidden time, then replays after reopen", async () => {
    const hook = renderHook(
      ({ itemId, mode }: { itemId: string | null; mode: "due" | "random" }) =>
        useReviewActivityTracker({
          item: itemId ? sentenceItem(itemId, mode) : null,
        }),
      {
        initialProps: { itemId: "101", mode: "due" } as {
          itemId: string | null;
          mode: "due" | "random";
        },
      },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await savedCount(1, hook.result.current.flush);
    expect((await savedEvents()).at(-1)).toMatchObject({
      delivered: false,
      event: {
        event_name: "review_active_delta",
        content_id: "101",
        duration_ms: 5_000,
        source_id: "epub:book:101",
        attributes: {
          review_kind: "sentence",
          review_mode: "due",
          review_item_id: "101",
          source_type: "epub",
          source_id: "epub:book:101",
          flush_reason: "heartbeat",
        },
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      hook.rerender({ itemId: "102", mode: "random" });
    });
    await savedCount(2, hook.result.current.flush);
    expect((await savedEvents()).at(-1)).toMatchObject({
      event: {
        content_id: "101",
        duration_ms: 2_000,
        attributes: { flush_reason: "item_change" },
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      setVisibility("hidden");
    });
    await savedCount(3, hook.result.current.flush);
    expect((await savedEvents()).at(-1)).toMatchObject({
      event: {
        content_id: "102",
        duration_ms: 2_000,
        attributes: {
          review_mode: "random",
          flush_reason: "hidden",
          foreground: false,
        },
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(await savedEvents()).toHaveLength(3);
    await act(async () => {
      setVisibility("visible");
      await vi.advanceTimersByTimeAsync(500);
      hook.unmount();
    });
    await savedCount(4, hook.result.current.flush);
    expect((await savedEvents()).at(-1)).toMatchObject({
      event: {
        content_id: "102",
        duration_ms: 500,
        attributes: { flush_reason: "unmount", foreground: true },
      },
    });
    expect(analyticsMocks.trackEvent).not.toHaveBeenCalled();
    expect(analyticsApi.batchEvents).not.toHaveBeenCalled();
    const keys = (await savedEvents()).map((row) => row.event.dedupe_key);
    cache.dispose();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(authService.getSessionScope());
    await business.reopen(cache, false);
    registerReviewActivity(business.runtime);
    expect((await savedEvents()).map((row) => row.event.dedupe_key)).toEqual(
      keys,
    );
    business.runtime.setAvailable(true);
    await business.runtime.flush();
    expect(analyticsApi.batchEvents).toHaveBeenCalledTimes(4);
    expect((await savedEvents()).every((row) => row.delivered)).toBe(true);
    await business.runtime.flush();
    expect(analyticsApi.batchEvents).toHaveBeenCalledTimes(4);
  });

  it("uses desktop authority and commits before packaged page hide", async () => {
    Object.defineProperty(window, "noQuitLingoDesktop", {
      configurable: true,
      value: {},
    });
    const hook = renderHook(() =>
      useReviewActivityTracker({ item: sentenceItem("101", "due") }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_250);
      window.dispatchEvent(new Event("pagehide"));
    });
    await savedCount(1, hook.result.current.flush);
    expect((await savedEvents()).at(-1)).toMatchObject({
      event: {
        source: "desktop",
        duration_ms: 1_250,
        attributes: { flush_reason: "hidden", foreground: false },
      },
    });
    hook.unmount();
  });

  it("refreshes the 60-second idle window from route input without backfilling the inactive gap", async () => {
    const hook = renderHook(() =>
      useReviewActivityTracker({ item: sentenceItem("101", "due") }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(75_000);
    });
    await savedCount(12, hook.result.current.flush);
    expect(
      (await savedEvents()).reduce(
        (total, row) => total + row.event.duration_ms!,
        0,
      ),
    ).toBe(60_000);
    await act(async () => {
      document.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(10_000);
      await hook.result.current.flush();
    });
    await savedCount(14, hook.result.current.flush);
    expect(
      (await savedEvents()).reduce(
        (total, row) => total + row.event.duration_ms!,
        0,
      ),
    ).toBe(70_000);
    expect(analyticsMocks.trackEvent).not.toHaveBeenCalled();
  });
});
