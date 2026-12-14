import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey } from "../identity";
import type { CacheResource } from "../types";
import {
  performanceTotalsResource,
  performanceProfileResource,
  statisticsDetailResource,
  projectPerformanceTotals,
  projectPerformanceProfile,
  projectStatisticsDetail,
  type StatisticsWindow,
} from "./statistics";

const totals = {
  study_time: { total_minutes: 90, total_seconds: 5_400 },
  reading_stats: { total_words: 1_250, articles_count: 3 },
};
const profile = {
  learning_language: "en",
  total_sentences_studied: 10,
  clear_count: 8,
  unclear_count: 2,
  clear_rate: 0.8,
  vocab_gap_count: 2,
  grammar_gap_count: 0,
  meaning_gap_count: 0,
  collocation_gap_count: 0,
};
const detail = {
  daily: [
    {
      date: "2026-09-08",
      total: 600,
      reading: 300,
      sentence_study: 200,
      voice: 100,
    },
  ],
  total_seconds: 600,
  podcast_channels: [
    {
      feed_id: 2,
      title: "Channel",
      image_url: "/api/podcast/feed/2/artwork",
      total_seconds: 60,
      total_minutes: 1,
    },
  ],
  meta: { resolved_timezone: "UTC", granularity: "day" },
};
const window: StatisticsWindow = {
  days: 30,
  granularity: "day",
  dateKey: "2026-09-08",
};
const options = { ...window, timezone: "UTC", locale: "en-US" };
afterEach(() => vi.useRealTimers());

describe("canonical statistics resources", () => {
  it("persists only used factual fields, not identifiers, warnings, recommendations or signed artwork", () => {
    expect(
      projectPerformanceTotals({
        ...totals,
        user_id: "private",
        secret: "token",
      }),
    ).toEqual(totals);
    expect(
      projectPerformanceProfile({
        ...profile,
        user_id: "private",
        insights: ["private"],
        recommendation: "unused",
      }),
    ).toEqual(profile);
    const projected = projectStatisticsDetail({
      ...detail,
      secret: "token",
      meta: {
        ...detail.meta,
        warnings: ["private backend path"],
        requested_timezone: "UTC",
      },
      podcast_channels: [
        {
          ...detail.podcast_channels[0],
          image_url: "https://host/image?access_token=private",
        },
      ],
    });
    expect(projected.podcast_channels[0].image_url).toBeNull();
    expect(JSON.stringify(projected)).not.toMatch(
      /private|warnings|secret|requested_timezone/,
    );
  });

  it("separates dates, windows, granularities, locale and timezone while retaining UTC summary semantics", () => {
    const request = vi.fn();
    const key = (value: typeof options) =>
      createCacheKey(statisticsDetailResource(request, value));
    expect(
      new Set([
        key(options),
        key({ ...options, dateKey: "2026-09-09" }),
        key({ ...options, days: 365 }),
        key({ ...options, granularity: "week" }),
        key({ ...options, timezone: "America/Los_Angeles" }),
        key({ ...options, locale: "zh-CN" }),
      ]).size,
    ).toBe(6);
    expect(performanceTotalsResource(request, window).parameters).toMatchObject(
      { timezone: "UTC", dateKey: window.dateKey },
    );
    expect(() =>
      statisticsDetailResource(request, {
        ...options,
        timezone: "private-invalid-zone",
      }),
    ).toThrow();
    expect(() =>
      performanceTotalsResource(request, { ...window, dateKey: "2026-02-30" }),
    ).toThrow();
  });

  it("binds the profile, including restored data, to the requested learning language", async () => {
    const foreign = { ...profile, learning_language: "es" };
    const request = vi.fn(async (_path: string) => Response.json(foreign));
    const resource = performanceProfileResource(request, "en");
    expect(resource.parameters).toEqual({ learningLanguage: "en" });
    expect(resource.validate(foreign)).toBe(false);
    await expect(
      resource.fetch({ signal: new AbortController().signal, validators: {} }),
    ).rejects.toMatchObject({ code: "invalid-response" });
    expect(request.mock.calls[0][0]).toBe(
      "/api/sentence-study/profile?learning_language=en",
    );
  });

  it("restores independent totals and details before held requests after rebuilding the cache runtime", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-08T10:00:00Z"));
    const storage = createMemoryCacheStorage();
    let cache = new ClientReadCache(storage);
    cache.setScope("account-a");
    const request = vi.fn(async (path: string) =>
      Response.json(
        path.includes("study-time")
          ? detail
          : path.includes("profile")
            ? profile
            : totals,
      ),
    );
    const resources: CacheResource<unknown>[] = [
      performanceTotalsResource(request, window),
      performanceProfileResource(request),
      statisticsDetailResource(request, options),
    ];
    for (const resource of resources) await cache.read(resource);
    cache.dispose();
    cache = new ClientReadCache(storage);
    cache.setScope("account-a");
    vi.advanceTimersByTime(61_000);
    const release: Array<(response: Response) => void> = [];
    request.mockImplementation(
      () => new Promise((resolve) => release.push(resolve)),
    );
    const restored = vi.fn();
    const reads = resources.map((resource) =>
      cache.read(resource, { onCached: restored }),
    );
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(restored).toHaveBeenCalledTimes(3);
    expect(release).toHaveLength(3);
    release.forEach((resolve, i) =>
      resolve(Response.json([totals, profile, detail][i])),
    );
    await Promise.all(reads);
    cache.dispose();
  });

  it("keeps eligible details on a reported database failure, but never saves that response as zero activity", async () => {
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage);
    cache.setScope("account-a");
    const request = vi.fn().mockResolvedValue(Response.json(detail));
    const resource = statisticsDetailResource(request, options);
    await cache.read(resource);
    request.mockImplementation(async () =>
      Response.json({
        ...detail,
        daily: [],
        total_seconds: 0,
        meta: { db_error: true, warnings: ["private SQL"] },
      }),
    );
    const failed = await cache.read(resource, { force: true });
    expect(failed.data.daily).toEqual(detail.daily);
    expect(failed.refreshFailed).toBe(true);
    cache.dispose();
    const freshScope = new ClientReadCache(storage);
    freshScope.setScope("account-b");
    await expect(freshScope.read(resource)).rejects.toMatchObject({
      code: "unavailable",
    });
    expect((await storage.usage("account-b")).entries).toBe(0);
    freshScope.dispose();
  });

  it("rejects malformed counts, duplicate periods, metadata mismatches and invalid stored projections", async () => {
    expect(() =>
      projectStatisticsDetail({ ...detail, meta: { db_error: "true" } }),
    ).toThrow();
    expect(() =>
      projectPerformanceTotals({
        ...totals,
        study_time: { total_minutes: -1 },
      }),
    ).toThrow();
    expect(() =>
      projectPerformanceProfile({ ...profile, clear_rate: 5 }),
    ).toThrow();
    expect(() =>
      projectStatisticsDetail({
        ...detail,
        daily: [...detail.daily, ...detail.daily],
      }),
    ).toThrow();
    const resource = statisticsDetailResource(
      async () =>
        Response.json({
          ...detail,
          meta: { resolved_timezone: "Asia/Shanghai" },
        }),
      options,
    );
    await expect(
      resource.fetch({ signal: new AbortController().signal, validators: {} }),
    ).rejects.toMatchObject({ code: "invalid-response" });
    expect(
      performanceProfileResource(vi.fn()).validate({
        ...profile,
        user_id: "private",
      }),
    ).toBe(false);
  });
});
