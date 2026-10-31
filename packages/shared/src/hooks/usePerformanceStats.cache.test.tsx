import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiGet,
  apiPost,
  ApiError,
  contentProgressApi,
  publishApiMutation,
} from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import { performanceProfileResource } from "../clientCache/resources/statistics";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  statisticsLocalResource,
  synchronizeStatistics,
  projectDailyActivity,
} from "../localData/features/statistics";
import { registerActivityCommands } from "../localData/features/activity";
import { snapshotLocalResource } from "../localData/snapshot";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { getStatisticsCalendar } from "./useStatisticsCalendar";
import {
  usePerformanceStats,
  usePerformanceStatsWarmup,
  useStudyTimeDetail,
  type PerformanceReadRuntime,
} from "./usePerformanceStats";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const scopeA = createCacheScope("https://statistics.test", "account-a");
const scopeB = createCacheScope("https://statistics.test", "account-b");
const asOf = "2026-09-08T12:00:00Z";
let renderer: ReactTestRenderer | undefined;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;
let unbindActivity: () => void;
let request: ReturnType<typeof vi.fn<NavigationRequest>>;
let runtime: PerformanceReadRuntime;
let days: number;
let value: number;
let included: string[];
let stats: ReturnType<typeof usePerformanceStats>;
let detail: ReturnType<typeof useStudyTimeDetail>;
let annual: ReturnType<typeof useStudyTimeDetail>;

function snapshot(zone: string, count = value, candidates: string[] = []) {
  const snapshotId =
    "00000000-0000-4000-8000-" + String(count).padStart(12, "0");
  return {
    snapshot_id: snapshotId,
    as_of: asOf,
    timezone: zone,
    units: "seconds-review-milliseconds",
    week_start: "monday",
    content_date_semantics: "recorded-local-date",
    event_date_semantics: "requested-timezone",
    coverage_start: "2025-09-08",
    coverage_end: "2026-09-08",
    receipt_rows: 0,
    included_event_ids: candidates.filter((id) => included.includes(id)),
    candidate_event_count: candidates.length,
    feed_rows: 0,
    daily: [projectDailyActivity({ date: "2026-09-08", reading: count * 60 })],
    windows: [30, 84, 365].map((days) => {
      const start = new Date(Date.parse(asOf) - days * 86400000)
        .toISOString()
        .slice(0, 10);
      return {
        days,
        start_inclusive: start,
        end_inclusive: "2026-09-08",
        feed_start_inclusive: start,
        boundary_through: start,
        boundary_days: [],
        sentence_review_ms: 0,
        article_review_ms: 0,
        totals: {
          study_time: {
            total_minutes: count,
            total_seconds: count * 60,
            breakdown: { reading: count * 60 },
          },
          reading_stats: { total_words: count, articles_count: 1 },
        },
      };
    }),
  };
}
function response(count = value) {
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
}
function values() {
  return [
    stats.stats?.study_time.total_minutes,
    stats.profile?.total_sentences_studied,
    detail.data ? detail.data.total_seconds! / 60 : undefined,
    annual.data ? annual.data.total_seconds! / 60 : undefined,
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
/** Ordinary bounded acquisition commits each page and its publication pointer.
 * No HTTP-cache warming or injected successful storage rows. */
async function prepare(zone = runtime.calendar.timezone) {
  let more = true;
  const resource = statisticsLocalResource({
    timezone: zone,
    days: 365,
    granularity: "day",
    dateKey: runtime.calendar.dateKey,
  });
  while (more) {
    await local.runtime.synchronize(
      {
        ...resource,
        synchronize: async (context) => {
          more = await synchronizeStatistics(context, zone);
        },
      },
      true,
    );
  }
}
async function prepareProfile() {
  await local.runtime.synchronize(
    snapshotLocalResource("statistics", performanceProfileResource(request)),
    true,
  );
}
async function restart() {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  queries.dispose();
  cache.dispose();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scopeA);
  unbindActivity();
  await local.rebind(cache);
  unbindActivity = registerActivityCommands(local.runtime);
  local.runtime.setAvailable(false);
  queries = createClientReadQueryClient(cache);
  runtime = { ...runtime, cache, queryClient: queries.client };
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(asOf));
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
  value = 10;
  days = 30;
  included = [];
  vi.mocked(apiPost).mockImplementation(async (path, input) => {
    if (path !== "/api/performance/snapshots")
      throw new Error("Unexpected statistics command");
    const body = input as { timezone: string; candidate_event_ids: string[] };
    return snapshot(body.timezone, value, body.candidate_event_ids) as never;
  });
  vi.mocked(apiGet).mockImplementation(async (path) => {
    const id = String(path).split("/")[4];
    if (!String(path).includes("/receipts?"))
      throw new Error("Unexpected statistics page");
    return { snapshot_id: id, event_ids: included, next_offset: null } as never;
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scopeA);
  local = await createHookLocalDataFixture(cache);
  queries = createClientReadQueryClient(cache);
  request = vi.fn(async (path) => {
    if (path !== "/api/sentence-study/profile")
      throw new Error("Unexpected profile request");
    return response();
  });
  runtime = {
    cache,
    request,
    queryClient: queries.client,
    calendar: getStatisticsCalendar(Date.now(), "UTC"),
    locale: "en-US",
  };
  unbindActivity = registerActivityCommands(local.runtime);
  vi.spyOn(contentProgressApi, "sendActivity").mockImplementation(
    async (event) => ({ status: "ok", event_id: event.event_id }),
  );
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  unbindActivity();
  queries.dispose();
  local.dispose();
  cache.dispose();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function Warmup() {
  usePerformanceStatsWarmup(runtime);
  return null;
}

describe("local-only statistics warmup", () => {
  it("restores saved screen queries before the first visit without remote work", async () => {
    await prepare();
    await prepareProfile();
    await restart();
    local.runtime.setAvailable(true);
    const synchronize = vi.spyOn(local.runtime, "synchronize");
    await act(async () => {
      renderer = create(<Warmup />);
    });
    await flush();
    const warmed = queries.client.getQueriesData({
      queryKey: [
        "local-data",
        scopeA,
        local.runtime.getAdmission()!.epoch,
        "statistics",
      ],
    });
    expect(warmed).toHaveLength(3);
    expect(
      warmed.every(([, result]) => (result as { data?: unknown }).data),
    ).toBe(true);
    expect(synchronize).not.toHaveBeenCalled();
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledOnce();
    local.runtime.setAvailable(false);
    await act(async () => {
      renderer!.update(
        <>
          <Warmup />
          <Harness />
        </>,
      );
    });
    expect(values()).toEqual([10, 10, 10, 10]);
    expect(stats.isLoading).toBe(false);
    expect(stats.isProfileLoading).toBe(false);
    expect(detail.isLoading).toBe(false);
    expect(annual.isLoading).toBe(false);
  });

  it("keeps local contributions current without acquiring another snapshot", async () => {
    await prepare();
    await prepareProfile();
    await restart();
    await act(async () => {
      renderer = create(<Warmup />);
    });
    await flush();
    await act(async () => {
      await contentProgressApi.postActivity({
        source_type: "epub",
        source_id: "epub:book:0",
        mode: "reading",
        local_date: "2026-09-08",
        active_seconds_delta: 300,
      });
    });
    await flush();
    await act(async () => {
      renderer!.update(
        <>
          <Warmup />
          <Harness />
        </>,
      );
    });
    expect(values()).toEqual([15, 10, 15, 15]);
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledOnce();
  });

  it("does not admit warm snapshots across account retirement", async () => {
    await prepare();
    await prepareProfile();
    await restart();
    await act(async () => {
      renderer = create(<Warmup />);
    });
    await flush();
    await act(async () => cache.setScope(scopeB));
    await flush();
    await act(async () => {
      renderer!.update(
        <>
          <Warmup />
          <Harness />
        </>,
      );
    });
    expect(values()).toEqual([undefined, undefined, undefined, undefined]);
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledOnce();
  });

  it("observes report denial before the first screen mount", async () => {
    await prepare();
    await prepareProfile();
    await restart();
    await act(async () => {
      renderer = create(<Warmup />);
    });
    await flush();
    await act(async () => {
      await (
        await local.runtime.context()
      ).commit({
        origin: "remote",
        upserts: [
          {
            collection: "resource-snapshots",
            id: "statistics:admission:UTC",
            parent: "statistics:admission",
            order: "statistics:admission:UTC",
            search: "",
            revision: null,
            value: { restricted: true },
          },
        ],
      });
    });
    await flush();
    await act(async () => {
      renderer!.update(
        <>
          <Warmup />
          <Harness />
        </>,
      );
    });
    expect(values()).toEqual([undefined, 10, undefined, undefined]);
    expect(stats.error).toMatchObject({ code: "restricted" });
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("committed statistics lifecycle", () => {
  it("projects local activity once, preserves it after transport acknowledgment, and restores all windows after replay and cache recreation", async () => {
    await prepare();
    await prepareProfile();
    await mount();
    expect(values()).toEqual([10, 10, 10, 10]);
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledOnce();
    local.runtime.setAvailable(false);
    await act(async () => {
      for (let i = 0; i < 2; i++)
        await contentProgressApi.postActivity({
          source_type: "epub",
          source_id: "epub:book:0",
          mode: "reading",
          local_date: "2026-09-08",
          active_seconds_delta: 300,
        });
    });
    await flush();
    expect(values()).toEqual([20, 10, 20, 20]);
    expect(await local.storage.operations(scopeA, 100)).toHaveLength(2);
    local.runtime.setAvailable(true);
    await act(async () => {
      await local.runtime.flush();
    });
    await flush();
    expect(contentProgressApi.sendActivity).toHaveBeenCalledTimes(2);
    expect(await local.storage.operations(scopeA, 100)).toEqual([]);
    expect(values()).toEqual([20, 10, 20, 20]);
    included = (
      await (
        await local.runtime.context()
      ).query({ collection: "activity-events", limit: 100 })
    ).records.map((row) => row.id);
    value = 20;
    await act(async () => {
      await prepare();
      await prepareProfile();
    });
    await flush();
    expect(values()).toEqual([20, 20, 20, 20]);
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
    await restart();
    publishApiMutation(scopeA, "POST", "/api/voice-session/end");
    request.mockReturnValue(new Promise<Response>(() => undefined));
    await mount();
    expect(values()).toEqual([20, 20, 20, 20]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      (
        await local.storage.query(scopeA, {
          collection: "activity-events",
          limit: 100,
        })
      ).records,
    ).toHaveLength(2);
  });

  it("rejects late old-account acquisition and keeps old-account replay from changing the active account", async () => {
    const releases: Array<() => void> = [];
    vi.mocked(apiPost).mockImplementation(
      (_path, input) =>
        new Promise((resolve) => {
          releases.push(() =>
            resolve(
              snapshot((input as { timezone: string }).timezone, 10) as never,
            ),
          );
        }),
    );
    request.mockImplementation(
      () =>
        new Promise<Response>((resolve) =>
          releases.push(() => resolve(response(10))),
        ),
    );
    await mount();
    expect(releases).toHaveLength(2);
    vi.mocked(apiPost).mockImplementation(
      async (_path, input) =>
        snapshot((input as { timezone: string }).timezone, 50) as never,
    );
    request.mockImplementation(async () => response(50));
    value = 50;
    await act(async () => {
      cache.setScope(scopeB);
    });
    await act(async () => {
      await local.runtime.context();
      await prepare();
    });
    await flush();
    expect(values()).toEqual([50, 50, 50, 50]);
    await act(async () => releases.forEach((release) => release()));
    await flush();
    expect(values()).toEqual([50, 50, 50, 50]);
    expect(
      (
        await local.storage.query(scopeA, {
          collection: "resource-snapshots",
          limit: 100,
        })
      ).records,
    ).toEqual([]);
    publishApiMutation(scopeA, "POST", "/api/content/progress/replay");
    await flush();
    expect(values()).toEqual([50, 50, 50, 50]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("shares canonical history across supported ranges and dates but isolates timezone acquisition from profile", async () => {
    await prepare();
    await prepareProfile();
    await mount();
    local.runtime.setAvailable(false);
    value = 20;
    days = 84;
    await rerender();
    expect(values()).toEqual([10, 10, 10, 10]);
    expect(apiPost).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    vi.setSystemTime(new Date("2026-09-09T12:00:00Z"));
    runtime = {
      ...runtime,
      calendar: { ...runtime.calendar, dateKey: "2026-09-09" },
    };
    await rerender();
    expect(values()).toEqual([10, 10, 10, 10]);
    expect(detail.coverage).toBe("partial");
    expect(detail.asOf).toBe(asOf);
    value = 40;
    runtime = {
      ...runtime,
      calendar: { ...runtime.calendar, timezone: "Asia/Shanghai" },
    };
    await rerender();
    expect(values()).toEqual([undefined, 10, undefined, undefined]);
    local.runtime.setAvailable(true);
    await act(async () => {
      await prepare("Asia/Shanghai");
    });
    await flush();
    expect(values()).toEqual([40, 10, 40, 40]);
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledOnce();
    runtime = {
      ...runtime,
      calendar: { ...runtime.calendar, utcDateKey: "2026-09-09" },
    };
    await rerender();
    expect(values()).toEqual([40, 10, 40, 40]);
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledOnce();
  });

  it("retains every published report window when an immutable acquisition expires, then recovers on explicit retry", async () => {
    await prepare();
    await prepareProfile();
    await mount();
    expect(values()).toEqual([10, 10, 10, 10]);
    value = 20;
    included = ["event:included"];
    vi.mocked(apiPost).mockImplementation(
      async (_path, input) =>
        ({
          ...snapshot((input as { timezone: string }).timezone),
          feed_rows: 1,
        }) as never,
    );
    vi.mocked(apiGet).mockRejectedValue(new ApiError(410, "snapshot_expired"));
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(values()).toEqual([10, 20, 10, 10]);
    expect(stats.error).toMatchObject({ code: "unavailable" });
    expect(
      (
        await local.storage.query(scopeA, {
          collection: "resource-snapshots",
          ids: [`statistics:admission:${runtime.calendar.timezone}`],
          limit: 1,
        })
      ).records,
    ).toEqual([]);
    // The explicit gesture replaces expiry once; repeated expiry still stops.
    expect(apiPost).toHaveBeenCalledTimes(3);
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await flush();
    expect(apiPost).toHaveBeenCalledTimes(3);
    expect(values()).toEqual([10, 20, 10, 10]);
    vi.mocked(apiPost).mockImplementation(
      async (_path, input) =>
        snapshot((input as { timezone: string }).timezone) as never,
    );
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(apiPost).toHaveBeenCalledTimes(4);
    expect(values()).toEqual([20, 20, 20, 20]);
  });

  it("preserves report admission when candidate registration expires before metadata acquisition", async () => {
    await prepare();
    await prepareProfile();
    await mount();
    const context = await local.runtime.context();
    const active = await context.checkpoint(
      `statistics:active:${runtime.calendar.timezone}`,
    );
    vi.mocked(apiPost).mockRejectedValue(
      new ApiError(410, "statistics_candidates_expired"),
    );
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(values()).toEqual([10, 10, 10, 10]);
    expect(
      await context.checkpoint(
        `statistics:active:${runtime.calendar.timezone}`,
      ),
    ).toEqual(active);
    expect(
      (
        await context.query({
          collection: "resource-snapshots",
          ids: [`statistics:admission:${runtime.calendar.timezone}`],
          limit: 1,
        })
      ).records,
    ).toEqual([]);
    value = 20;
    vi.mocked(apiPost).mockImplementation(
      async (_path, input) =>
        snapshot((input as { timezone: string }).timezone) as never,
    );
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(values()).toEqual([20, 20, 20, 20]);
  });

  it("retains committed history past cache age and transient failure, but withdraws denial until explicit retry", async () => {
    await prepare();
    await prepareProfile();
    await mount();
    vi.mocked(apiPost).mockRejectedValue(
      new TypeError("private transport diagnostic"),
    );
    request.mockRejectedValue(new TypeError("private profile diagnostic"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        CLIENT_CACHE_LIMITS.domains.statistics.displayMs + 1,
      );
    });
    await flush();
    expect(values()).toEqual([10, 10, 10, 10]);
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(values()).toEqual([10, 10, 10, 10]);
    expect(stats.error).toMatchObject({ code: "unavailable" });
    const refreshFailure = stats.error;
    const profileFailure = stats.profileError;
    const failedRefreshCalls =
      vi.mocked(apiPost).mock.calls.length + request.mock.calls.length;
    // Background observations redraw normal retained charts. Neither their error
    // identity nor transport count should change without another refresh attempt.
    for (let render = 0; render < 3; render++) {
      await rerender();
      expect(values()).toEqual([10, 10, 10, 10]);
      expect(stats.error).toBe(refreshFailure);
      expect(stats.profileError).toBe(profileFailure);
    }
    expect(
      vi.mocked(apiPost).mock.calls.length + request.mock.calls.length,
    ).toBe(failedRefreshCalls);
    vi.mocked(apiPost).mockRejectedValue(
      new ApiError(403, "statistics_denied"),
    );
    request.mockImplementation(async () => new Response(null, { status: 403 }));
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
    });
    await flush();
    expect(values()).toEqual([undefined, undefined, undefined, undefined]);
    const deniedCalls =
      vi.mocked(apiPost).mock.calls.length + request.mock.calls.length;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await flush();
    expect(
      vi.mocked(apiPost).mock.calls.length + request.mock.calls.length,
    ).toBe(deniedCalls);
    value = 60;
    vi.mocked(apiPost).mockImplementation(
      async (_path, input) =>
        snapshot((input as { timezone: string }).timezone) as never,
    );
    request.mockImplementation(async () => response());
    await act(async () => {
      await Promise.all([stats.refetch(), detail.refetch(), annual.refetch()]);
      await prepare();
    });
    await flush();
    expect(values()).toEqual([60, 60, 60, 60]);
  });
});
