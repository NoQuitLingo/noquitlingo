import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createCacheKey } from "../identity";
import { createMemoryCacheStorage } from "../memoryStorage";
import {
  navigationContinueResource,
  navigationSummaryResource,
  projectNavigationContinue,
  projectNavigationSummary,
} from "./navigation";

const summary = () => ({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "epub:book",
          source_type: "epub",
          item_id: "book",
          title: "Book",
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});
const continueItem = () => ({
  id: "epub:book:0",
  source_type: "epub",
  content_id: "book",
  mode: "sentence_study",
  title: "Book",
  path: "/sentence-study?book_id=book",
  progress_percent: 35,
  next_chapter_handoff: {
    kind: "completed_to_next",
    completed_source_id: "epub:book:0",
    completed_unit_index: 0,
    completed_subtitle: "Finished chapter",
  },
});
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { ETag: '"revision-1"', "Content-Type": "application/json" },
  });

describe("navigation read resources", () => {
  it("projects only display fields, keeps stable versioned thumbnail URLs, and strips signed URLs/error details", () => {
    const value = summary();
    Object.assign(value.collections.reading.previews[0], {
      thumbnail_url:
        "/api/content/asset?source_id=epub%3Abook&asset_path=thumbnail&revision=abc",
      cover_url: "https://cdn.test/cover?X-Amz-Signature=secret",
      problem_detail: "private/path/provider-error",
      access_token: "secret",
      canonical_id: "book-id",
      track_count: 5,
    });
    const projected = projectNavigationSummary(value);
    expect(projected.collections.reading.previews[0]).toMatchObject({
      cover_url: null,
      canonical_id: "book-id",
      track_count: 5,
    });
    expect(projected.collections.reading.previews[0].thumbnail_url).toContain(
      "revision=abc",
    );
    expect(JSON.stringify(projected)).not.toContain("secret");
    expect(JSON.stringify(projected)).not.toContain("provider-error");
    expect(
      navigationSummaryResource(vi.fn(), { locale: "en-US" }).validate(
        projected,
      ),
    ).toBe(true);
    expect(
      navigationSummaryResource(vi.fn(), { locale: "en-US" }).validate(value),
    ).toBe(false);
  });

  it("preserves mode, resume and completed-to-next handoff without storing arbitrary server fields", () => {
    const item = { ...continueItem(), debug: "private-data" };
    expect(projectNavigationContinue({ items: [item] })).toEqual({
      items: [continueItem()],
    });
    expect(() =>
      projectNavigationContinue({
        items: [{ ...item, path: "/reading?token=secret" }],
      }),
    ).toThrow();
    expect(() =>
      projectNavigationContinue({
        items: [{ ...item, path: "/\\external.test" }],
      }),
    ).toThrow();
    expect(() =>
      projectNavigationContinue({ items: [{ ...item, mode: "unknown" }] }),
    ).toThrow();
  });

  it("isolates locale, preview window, collection and device-local response variants", () => {
    const request = vi.fn();
    const base = { locale: "en-US", previewLimit: 12 };
    const keys = [
      base,
      { ...base, locale: "zh-CN" },
      { ...base, previewLimit: 24 },
      { ...base, collection: "audiobook" as const },
    ].map((options) =>
      createCacheKey(navigationSummaryResource(request, options)),
    );
    expect(new Set(keys).size).toBe(4);
    expect(
      createCacheKey(navigationContinueResource(request, { locale: "en-US" })),
    ).not.toBe(
      createCacheKey(
        navigationContinueResource(request, {
          locale: "en-US",
          includeDeviceLocal: true,
        }),
      ),
    );
  });

  it("restores old home data before conditional response and never extends age on a transient failure", async () => {
    let now = 1_000_000;
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("test-account");
    const request = vi.fn().mockResolvedValueOnce(json(summary()));
    const resource = navigationSummaryResource(request, {
      locale: "en-US",
      previewLimit: 12,
    });
    await cache.read(resource);
    now += 61_000;
    let finish!: (response: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const cached = vi.fn();
    const pending = cache.read(resource, { onCached: cached });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(cached).toHaveBeenCalledWith(
      expect.objectContaining({
        updatedAt: 1_000_000,
        source: "disk",
        data: summary(),
      }),
    );
    expect(request.mock.calls[1]?.[1].headers).toEqual({
      "If-None-Match": '"revision-1"',
    });
    finish(new Response(null, { status: 503 }));
    await expect(pending).resolves.toMatchObject({
      updatedAt: 1_000_000,
      refreshFailed: true,
    });
    cache.dispose();
  });

  it("uses a shorter freshness window for continue state than source metadata", async () => {
    let now = 1_000_000;
    const cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => now,
    });
    cache.setScope("test-account");
    const request = vi
      .fn()
      .mockImplementation((path: string) =>
        Promise.resolve(
          json(
            path.includes("source-summary")
              ? summary()
              : { items: [continueItem()] },
          ),
        ),
      );
    const sources = navigationSummaryResource(request, { locale: "en-US" });
    const progress = navigationContinueResource(request, { locale: "en-US" });
    await Promise.all([cache.read(sources), cache.read(progress)]);
    now += 6_000;
    await Promise.all([cache.read(sources), cache.read(progress)]);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2]?.[0]).toBe("/api/content/continue?limit=20");
    cache.dispose();
  });
});
