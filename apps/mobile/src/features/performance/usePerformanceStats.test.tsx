import React from "react";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
} from "@testing-library/react-native/pure";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiGet } from "@lumoralingo/api";
import {
  usePerformanceStats,
  getStatisticsCalendar,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
}));
const clients: QueryClient[] = [];
const caches: ClientReadCache[] = [];
const stats = {
  study_time: { total_minutes: 1 },
  reading_stats: { total_words: 100, articles_count: 1 },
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

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
  caches.push(cache);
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
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}
beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiGet).mockImplementation(async (url) =>
    url === "/api/sentence-study/profile" ? profile : stats,
  );
});
afterEach(async () => {
  await cleanup();
  for (const client of clients.splice(0)) client.clear();
  for (const cache of caches.splice(0)) cache.dispose();
});

describe("usePerformanceStats query ownership", () => {
  it("reuses the profile on range changes and refreshes both resources explicitly", async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(apiGet).toHaveBeenCalledTimes(2);
    const refetch = view.result.current.refetch;
    view.rerender({ days: 84, granularity: "week" });
    await waitFor(() => expect(view.result.current.stats).toEqual(stats));
    expect(apiGet).toHaveBeenCalledTimes(3);
    expect(
      vi
        .mocked(apiGet)
        .mock.calls.filter(([url]) => url === "/api/sentence-study/profile"),
    ).toHaveLength(1);
    expect(view.result.current.refetch).toBe(refetch);
    await act(async () => {
      await refetch();
    });
    expect(apiGet).toHaveBeenCalledTimes(5);
    expect(vi.mocked(apiGet).mock.calls.at(-2)?.[0]).toContain(
      "days=84&granularity=week",
    );
  });

  it("reuses in-flight totals/profile requests on repeated refresh", async () => {
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const resolvers: Array<(value: unknown) => void> = [];
    vi.mocked(apiGet).mockImplementation(
      () => new Promise((resolve) => resolvers.push(resolve)),
    );
    let first!: ReturnType<typeof view.result.current.refetch>;
    let second!: ReturnType<typeof view.result.current.refetch>;
    act(() => {
      first = view.result.current.refetch();
      second = view.result.current.refetch();
    });
    await waitFor(() => expect(resolvers).toHaveLength(2));
    await act(async () => {
      resolvers.forEach((resolve, i) => resolve(i === 0 ? stats : profile));
      await Promise.all([first, second]);
    });
    expect(apiGet).toHaveBeenCalledTimes(4);
  });

  it("retains stats when the optional profile fails", async () => {
    vi.mocked(apiGet).mockImplementation(async (url) => {
      if (url === "/api/sentence-study/profile") throw new Error("unavailable");
      return stats;
    });
    const view = setup();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.stats).toEqual(stats);
    expect(view.result.current.profile).toBeNull();
    expect(view.result.current.error).toBeNull();
  });
});
