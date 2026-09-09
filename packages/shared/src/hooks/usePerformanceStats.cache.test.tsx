import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishApiMutation } from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { bindClientCacheMutations } from "../clientCache/mutationInvalidation";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { getStatisticsCalendar } from "./useStatisticsCalendar";
import {
  usePerformanceStats,
  useStudyTimeDetail,
  type PerformanceReadRuntime,
} from "./usePerformanceStats";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let renderer: ReactTestRenderer | undefined;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let stopMutations: () => void;
let request: ReturnType<typeof vi.fn<NavigationRequest>>;
let runtime: PerformanceReadRuntime;
let days: number;
let value: number;
let stats: ReturnType<typeof usePerformanceStats>;
let detail: ReturnType<typeof useStudyTimeDetail>;
let annual: ReturnType<typeof useStudyTimeDetail>;

function response(path: string, count = value) {
  const url = new URL(path, "https://example.test");
  if (url.pathname === "/api/performance")
    return Response.json({
      study_time: { total_minutes: count },
      reading_stats: { total_words: count, articles_count: 1 },
    });
  if (url.pathname === "/api/sentence-study/profile")
    return Response.json({
      total_sentences_studied: count,
      clear_count: count,
      unclear_count: 0,
      clear_rate: 1,
      vocab_gap_count: 0,
      grammar_gap_count: 0,
      meaning_gap_count: 0,
      collocation_gap_count: 0,
    });
  if (url.pathname === "/api/performance/study-time")
    return Response.json({
      daily: [
        {
          date: "2026-09-08",
          total: count,
          reading: count,
          sentence_study: 0,
          voice: 0,
        },
      ],
      podcast_channels: [],
      meta: {
        resolved_timezone: url.searchParams.get("tz"),
        granularity: url.searchParams.get("granularity"),
      },
    });
  throw new Error("Unexpected statistics request");
}
function values() {
  return [
    stats.stats?.study_time.total_minutes,
    stats.profile?.total_sentences_studied,
    detail.data?.daily[0]?.total,
    annual.data?.daily[0]?.total,
  ];
}
function Harness() {
  stats = usePerformanceStats(days, "day", runtime);
  detail = useStudyTimeDetail(days, "day", runtime);
  annual = useStudyTimeDetail(365, "day", runtime);
  return <span>{JSON.stringify(values())}</span>;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(<Harness />);
  });
  await flush();
}
async function rerender() {
  await act(async () => {
    renderer?.update(<Harness />);
  });
  await flush();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-08T12:00:00Z"));
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (String(args[0]).includes("react-test-renderer is deprecated")) return;
    log(...args);
  });
  storage = createMemoryCacheStorage();
  cache = new ClientReadCache(storage);
  cache.setScope("account-a");
  queries = createClientReadQueryClient(cache);
  stopMutations = bindClientCacheMutations(cache);
  value = 10;
  days = 30;
  request = vi.fn(async (path) => response(path));
  runtime = {
    cache,
    request,
    queryClient: queries.client,
    calendar: getStatisticsCalendar(Date.now(), "UTC"),
    locale: "en-US",
  };
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  stopMutations();
  queries.dispose();
  cache.dispose();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("actual statistics cache lifecycle", () => {
  it("refreshes all four fresh representations on replay and removes detached snapshots on learning writes", async () => {
    await mount();
    expect(values()).toEqual([10, 10, 10, 10]);
    expect(request).toHaveBeenCalledTimes(4);
    value = 20;
    publishApiMutation("account-a", "POST", "/api/content/progress/replay");
    await flush();
    expect(values()).toEqual([20, 20, 20, 20]);
    expect(request).toHaveBeenCalledTimes(8);
    await act(async () => renderer?.unmount());
    renderer = undefined;
    value = 30;
    publishApiMutation("account-a", "POST", "/api/voice-session/end");
    await flush();
    expect((await storage.usage("account-a")).entries).toBe(0);
    expect(queries.client.getQueryCache().getAll()).toHaveLength(0);
    await mount();
    expect(values()).toEqual([30, 30, 30, 30]);
    expect(request).toHaveBeenCalledTimes(12);
  });

  it("rejects late old-account reads and keeps old-account replay from clearing the active account", async () => {
    const releases: Array<() => void> = [];
    request.mockImplementation(
      (path) =>
        new Promise<Response>((resolve) => {
          releases.push(() => resolve(response(path, 10)));
        }),
    );
    await mount();
    expect(releases).toHaveLength(4);
    request.mockImplementation(async (path) => response(path, 50));
    await act(async () => {
      cache.setScope("account-b");
    });
    await flush();
    expect(values()).toEqual([50, 50, 50, 50]);
    await act(async () => releases.forEach((release) => release()));
    await flush();
    expect(values()).toEqual([50, 50, 50, 50]);
    expect((await storage.usage("account-a")).entries).toBe(0);
    publishApiMutation("account-a", "POST", "/api/content/progress/replay");
    await flush();
    expect(values()).toEqual([50, 50, 50, 50]);
    expect((await storage.usage("account-b")).entries).toBe(4);
    expect(request).toHaveBeenCalledTimes(8);
  });

  it("separates range, local date and timezone without re-reading unrelated representations", async () => {
    await mount();
    value = 20;
    days = 7;
    await rerender();
    expect(values()).toEqual([20, 10, 20, 10]);
    expect(request).toHaveBeenCalledTimes(6);
    value = 30;
    runtime = {
      ...runtime,
      calendar: { ...runtime.calendar, dateKey: "2026-09-09" },
    };
    await rerender();
    expect(values()).toEqual([20, 10, 30, 30]);
    value = 40;
    runtime = {
      ...runtime,
      calendar: { ...runtime.calendar, timezone: "Asia/Shanghai" },
    };
    await rerender();
    expect(values()).toEqual([20, 10, 40, 40]);
    expect(request).toHaveBeenCalledTimes(10);
    value = 50;
    runtime = {
      ...runtime,
      calendar: { ...runtime.calendar, utcDateKey: "2026-09-09" },
    };
    await rerender();
    expect(values()).toEqual([50, 10, 40, 40]);
    expect(request).toHaveBeenCalledTimes(11);
  });

  it("withdraws expired and denied statistics and only explicit retry restores denied reads", async () => {
    await mount();
    request.mockRejectedValue(new Error("private transport diagnostic"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        CLIENT_CACHE_LIMITS.domains.statistics.displayMs + 1,
      );
    });
    await flush();
    expect(values()).toEqual([undefined, undefined, undefined, undefined]);
    request.mockImplementation(async () => new Response(null, { status: 403 }));
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(values()).toEqual([undefined, undefined, undefined, undefined]);
    const deniedCalls = request.mock.calls.length;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(deniedCalls);
    request.mockImplementation(async (path) => response(path, 60));
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(values()).toEqual([60, 60, 60, 60]);
  });
});
