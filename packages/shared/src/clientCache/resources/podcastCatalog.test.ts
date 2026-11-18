import { describe, expect, it, vi } from "vitest";
import {
  projectPodcastSubscriptions,
  podcastSubscriptionsResource,
} from "./podcastCatalog";
import { createCacheKey } from "../identity";

describe("podcast subscription cache representation", () => {
  it("keeps structured artwork versions and projects out secrets, raw errors and extra response fields", () => {
    const data = projectPodcastSubscriptions([
      {
        id: 7,
        title: "Podcast",
        author: "Host",
        rss_url: "https://feed.test/rss?token=private",
        image_url: "data:image/png;base64,private",
        artwork: {
          thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb&v=2",
          image_url: "https://media.test/cover?signature=private",
          version: "2",
        },
        access_token: "secret",
        problem_detail: "backend path",
        episode_count: 4,
      },
    ]);
    expect(data).toEqual([
      {
        id: 7,
        title: "Podcast",
        rss_url: "",
        author: "Host",
        episode_count: 4,
        artwork: {
          thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb&v=2",
          image_url: null,
          version: "2",
        },
      },
    ]);
    const request = vi.fn();
    expect(podcastSubscriptionsResource(request, "en-US").validate(data)).toBe(
      true,
    );
    expect(
      podcastSubscriptionsResource(request, "en-US").validate([
        { ...data[0], raw_error: "private" },
      ]),
    ).toBe(false);
  });

  it("uses an explicit conditional endpoint and locale-scoped identity", async () => {
    const request = vi.fn(async () =>
      Response.json(
        [{ id: 1, title: "Feed", rss_url: "https://feed.test/rss" }],
        { headers: { ETag: '"v2"' } },
      ),
    );
    const resource = podcastSubscriptionsResource(request, "en-US");
    const result = await resource.fetch({
      signal: new AbortController().signal,
      validators: { etag: '"v1"' },
    });
    expect(request).toHaveBeenCalledWith(
      "/api/podcast/feeds",
      expect.objectContaining({ headers: { "If-None-Match": '"v1"' } }),
    );
    expect(result).toMatchObject({ status: "modified", etag: '"v2"' });
    expect(createCacheKey(resource)).not.toBe(
      createCacheKey(podcastSubscriptionsResource(request, "zh-CN")),
    );
  });
});
