import React from "react";
import { AppState, type AppStateStatus } from "react-native";
import {
  act,
  cleanupAsync,
  render,
  waitFor,
} from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyticsApi, authService } from "@lumoralingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import {
  registerReviewActivity,
  type SavedReviewActivity,
} from "@lumoralingo/shared/local-data";
import type {
  ReviewActivityItem,
  ReviewActivityMode,
} from "@lumoralingo/shared";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../../test/localDataFixture";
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
let cache: ClientReadCache, business: MobileLocalFixture;
async function savedEvents() {
  const context = await business.runtime.context();
  return (
    await context.query({
      collection: "activity-events",
      parent: "review",
      limit: 20,
    })
  ).records
    .map((row) => row.value as unknown as SavedReviewActivity)
    .sort((a, b) => a.event.occurred_at.localeCompare(b.event.occurred_at));
}
function Harness({ itemId, mode }: { itemId: string; mode: "due" | "random" }) {
  useMobileReviewActivityTracker({ item: sentenceItem(itemId, mode) });
  return React.createElement("ReviewActivityHarness");
}

describe("useMobileReviewActivityTracker", () => {
  let appStateListener: ((state: AppStateStatus) => void) | null = null;
  const removeSubscription = vi.fn();
  beforeEach(async () => {
    vi.clearAllMocks();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(createCacheScope("https://review.test", "review-account"));
    business = await createMobileLocalFixture(cache);
    registerReviewActivity(business.runtime);
    vi.spyOn(authService, "captureLocalAdmissionGuard").mockImplementation(
      () => {
        const admission = cache.getAdmission();
        return () => cache.getAdmission() === admission;
      },
    );
    vi.spyOn(analyticsApi, "batchEvents").mockResolvedValue({
      accepted: 1,
      deduped: 0,
      rejected: 0,
      errors: [],
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-23T00:00:00.000Z"));
    appStateListener = null;
    vi.spyOn(AppState, "addEventListener").mockImplementation(
      (_event, listener) => {
        appStateListener = listener;
        return { remove: removeSubscription };
      },
    );
  });
  afterEach(async () => {
    await cleanupAsync();
    business.dispose();
    cache.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("commits background/unmount deltas, excludes the inactive gap, and replays after a real reopen", async () => {
    const view = render(<Harness itemId="101" mode="due" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
      appStateListener?.("background");
    });
    await waitFor(async () => expect(await savedEvents()).toHaveLength(1));
    expect((await savedEvents())[0]).toMatchObject({
      delivered: false,
      event: {
        source: "mobile",
        source_id: "epub:book:101",
        content_id: "101",
        duration_ms: 3_000,
        attributes: {
          review_kind: "sentence",
          review_item_id: "101",
          source_type: "epub",
          source_id: "epub:book:101",
          flush_reason: "background",
          foreground: false,
        },
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      appStateListener?.("active");
      await vi.advanceTimersByTimeAsync(1_000);
      view.unmount();
    });
    await waitFor(async () => expect(await savedEvents()).toHaveLength(2));
    expect((await savedEvents())[1]).toMatchObject({
      delivered: false,
      event: {
        content_id: "101",
        duration_ms: 1_000,
        attributes: { flush_reason: "unmount", foreground: true },
      },
    });
    expect(removeSubscription).toHaveBeenCalledOnce();
    expect(analyticsMocks.trackEvent).not.toHaveBeenCalled();
    expect(analyticsApi.batchEvents).not.toHaveBeenCalled();
    const keys = (await savedEvents()).map((row) => row.event.dedupe_key);
    const nextCache = new ClientReadCache(createMemoryCacheStorage());
    nextCache.setScope(cache.getScope());
    cache.dispose();
    cache = nextCache;
    await business.reopen(cache);
    registerReviewActivity(business.runtime);
    expect((await savedEvents()).map((row) => row.event.dedupe_key)).toEqual(
      keys,
    );
    business.runtime.setAvailable(true);
    await business.runtime.flush();
    expect(analyticsApi.batchEvents).toHaveBeenCalledTimes(2);
    expect((await savedEvents()).every((row) => row.delivered)).toBe(true);
    await business.runtime.flush();
    expect(analyticsApi.batchEvents).toHaveBeenCalledTimes(2);
  });

  it("attributes transitions to the old item and persists the new random-review delta", async () => {
    const view = render(<Harness itemId="101" mode="due" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      view.rerender(<Harness itemId="202" mode="random" />);
    });
    await waitFor(async () => expect(await savedEvents()).toHaveLength(1));
    expect((await savedEvents())[0]).toMatchObject({
      event: {
        content_id: "101",
        duration_ms: 2_000,
        attributes: { flush_reason: "item_change" },
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      view.unmount();
    });
    await waitFor(async () => expect(await savedEvents()).toHaveLength(2));
    expect((await savedEvents())[1]).toMatchObject({
      event: {
        content_id: "202",
        duration_ms: 1_000,
        attributes: { review_mode: "random" },
      },
    });
    expect(analyticsMocks.trackEvent).not.toHaveBeenCalled();
  });
});
