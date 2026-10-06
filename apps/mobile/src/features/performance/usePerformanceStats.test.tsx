import React from "react";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
} from "@testing-library/react-native/pure";
import { apiGet, apiPost } from "@lumoralingo/api";
import {
  usePerformanceStats,
  getStatisticsCalendar,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import {
  prepareStatistics,
  statisticsSnapshot,
  statisticsReceiptPage,
} from "../../test/statisticsFixture";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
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
const profile = {
  total_sentences_studied: 10,
  clear_count: 8,
  unclear_count: 2,
  clear_rate: 0.8,
  vocab_gap_count: 2,
  grammar_gap_count: 0,
  meaning_gap_count: 0,
  collocation_gap_count: 0,
};
const profileCalls = () =>
  vi
    .mocked(apiGet)
    .mock.calls.filter(([url]) => url === "/api/sentence-study/profile");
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
    .mockImplementation(async (url) =>
      url === "/api/sentence-study/profile"
        ? profile
        : statisticsReceiptPage(url),
    );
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
  it("reuses committed totals/profile on range changes and refreshes the current resources explicitly", async () => {
    const view = await setup();
    await waitFor(() => expect(view.result.current.stats).toEqual(stats));
    await waitFor(() => expect(view.result.current.profile).toEqual(profile));
    expect(profileCalls()).toHaveLength(1);
    expect(apiPost).toHaveBeenCalledTimes(1);
    const refetch = view.result.current.refetch;
    view.rerender({ days: 84, granularity: "week" });
    await waitFor(() => expect(view.result.current.stats).toEqual(stats));
    expect(profileCalls()).toHaveLength(1);
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(view.result.current.refetch).toBe(refetch);
    await act(async () => {
      await refetch();
    });
    expect(profileCalls()).toHaveLength(2);
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(
      vi
        .mocked(apiGet)
        .mock.calls.some(
          ([url]) =>
            url.startsWith("/api/stats?") ||
            url.startsWith("/api/stats/study-details"),
        ),
    ).toBe(false);
  });

  it("coalesces repeated refresh of immutable snapshot/profile acquisitions", async () => {
    const view = await setup();
    await waitFor(() => expect(view.result.current.profile).toEqual(profile));
    let releaseSnapshot!: (
      value: ReturnType<typeof statisticsSnapshot>,
    ) => void;
    let releaseProfile!: (value: typeof profile) => void;
    vi.mocked(apiPost).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseSnapshot = resolve;
        }),
    );
    vi.mocked(apiGet).mockImplementation((url) =>
      url === "/api/sentence-study/profile"
        ? new Promise((resolve) => {
            releaseProfile = resolve;
          })
        : Promise.resolve(statisticsReceiptPage(url)),
    );
    let first!: ReturnType<typeof view.result.current.refetch>;
    let second!: ReturnType<typeof view.result.current.refetch>;
    act(() => {
      first = view.result.current.refetch();
      second = view.result.current.refetch();
    });
    await waitFor(() => expect(releaseSnapshot).toBeTypeOf("function"));
    await waitFor(() => expect(releaseProfile).toBeTypeOf("function"));
    expect(profileCalls()).toHaveLength(2);
    expect(apiPost).toHaveBeenCalledTimes(2);
    await act(async () => {
      releaseSnapshot(statisticsSnapshot({ minutes: 1 }));
      releaseProfile(profile);
      await Promise.all([first, second]);
    });
    expect(profileCalls()).toHaveLength(2);
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(view.result.current.stats).toEqual(stats);
  });

  it("retains committed statistics when the optional profile fails", async () => {
    vi.mocked(apiGet).mockImplementation(async (url) => {
      if (url === "/api/sentence-study/profile") throw new Error("unavailable");
      return statisticsReceiptPage(url);
    });
    const view = await setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.stats).toEqual(stats);
    expect(view.result.current.profile).toBeNull();
    expect(view.result.current.error).toBeNull();
  });
});
