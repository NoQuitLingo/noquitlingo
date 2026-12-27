import React from "react";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
} from "@testing-library/react-native/pure";
import { apiGet, apiPost } from "@noquitlingo/api";
import {
  usePerformanceStats,
  getStatisticsCalendar,
  type PerformanceGranularity,
} from "@noquitlingo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import {
  prepareStatistics,
  statisticsSnapshot,
  statisticsReceiptPage,
} from "../../test/statisticsFixture";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
const owners: MobileLocalFixture[] = [];
const caches: ClientReadCache[] = [];
const stats = {
  study_time: {
    total_minutes: 1,
    total_seconds: 60,
    breakdown: { sentence_review: 0, article_review: 0, review: 0 },
  },
  reading_stats: { total_words: 1250, articles_count: 3 },
};
async function setup() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://backend.test", "account-a"));
  caches.push(cache);
  const fixture = await createMobileLocalFixture(cache);
  owners.push(fixture);
  await prepareStatistics(fixture);
  fixture.runtime.setAvailable(true);
  const runtime = {
    cache,
    request: async (path: string, options: RequestInit) =>
      Response.json(await apiGet(path, options)),
    calendar: getStatisticsCalendar(),
    locale: "en-US",
  };
  return renderHook(
    ({
      days,
      granularity,
    }: {
      days: number;
      granularity: PerformanceGranularity;
    }) => usePerformanceStats(days, granularity, runtime),
    {
      initialProps: { days: 30, granularity: "day" as PerformanceGranularity },
      wrapper: fixture.wrapper,
    },
  );
}
beforeEach(() => {
  vi.mocked(apiGet)
    .mockReset()
    .mockImplementation(async (url) => statisticsReceiptPage(url));
  vi.mocked(apiPost)
    .mockReset()
    .mockImplementation(async () => statisticsSnapshot({ minutes: 1 }));
});
afterEach(async () => {
  await cleanup();
  for (const owner of owners.splice(0)) owner.dispose();
  for (const cache of caches.splice(0)) cache.dispose();
});

describe("usePerformanceStats query ownership", () => {
  it("reuses committed totals and active days on range changes without fetching a sentence profile", async () => {
    const view = await setup();
    await waitFor(() => expect(view.result.current.stats).toEqual(stats));
    expect(view.result.current.activeDays).toBe(1);
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPost).toHaveBeenCalledTimes(1);
    const refetch = view.result.current.refetch;
    view.rerender({ days: 84, granularity: "week" });
    await waitFor(() => expect(view.result.current.stats).toEqual(stats));
    expect(view.result.current.activeDays).toBe(1);
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(view.result.current.refetch).toBe(refetch);
    await act(async () => {
      await refetch();
    });
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPost).toHaveBeenCalledTimes(2);
  });

  it("coalesces repeated refresh of the immutable statistics snapshot", async () => {
    const view = await setup();
    await waitFor(() => expect(view.result.current.stats).toEqual(stats));
    let releaseSnapshot!: (
      value: ReturnType<typeof statisticsSnapshot>,
    ) => void;
    vi.mocked(apiPost).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseSnapshot = resolve;
        }),
    );
    let first!: ReturnType<typeof view.result.current.refetch>;
    let second!: ReturnType<typeof view.result.current.refetch>;
    act(() => {
      first = view.result.current.refetch();
      second = view.result.current.refetch();
    });
    await waitFor(() => expect(releaseSnapshot).toBeTypeOf("function"));
    expect(apiPost).toHaveBeenCalledTimes(2);
    await act(async () => {
      releaseSnapshot(statisticsSnapshot({ minutes: 1 }));
      await Promise.all([first, second]);
    });
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(apiGet).not.toHaveBeenCalled();
    expect(view.result.current.stats).toEqual(stats);
    expect(view.result.current.activeDays).toBe(1);
  });
});
