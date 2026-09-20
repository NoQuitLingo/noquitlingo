import { describe, expect, it, vi } from "vitest";
import { podcastRecentResource, projectPodcastRecent } from "./podcastRecent";

const input = [
  {
    episode: {
      id: 1,
      title: "Episode",
      position_seconds: 30,
      duration_seconds: 100,
      is_finished: false,
      audio_url: "https://audio.test/file?token=secret",
      transcript_text: "private",
      artwork: {
        thumbnail_url: "/api/podcast/episode/1/artwork?variant=thumb",
      },
    },
    feed: {
      id: 2,
      title: "Feed",
      image_url: "https://image.test/cover?token=secret",
    },
  },
];

describe("podcast Continue Listening cache", () => {
  it("persists only safe preview fields, not playback credentials or transcripts", () => {
    const result = projectPodcastRecent(input);
    expect(result[0].episode.position_seconds).toBe(30);
    expect(result[0].episode.artwork?.thumbnail_url).toContain("variant=thumb");
    expect(JSON.stringify(result)).not.toMatch(
      /secret|private|audio_url|transcript/,
    );
    const resource = podcastRecentResource(vi.fn(), "en-US");
    expect(resource.domain).toBe("user-state-preview");
    expect(resource.validate(result)).toBe(true);
    expect(resource.validate(input)).toBe(false);
    expect(resource.validate([{ episode: { id: -1 }, feed: {} }])).toBe(false);
  });
  it("requests conditional recent progress from its domain endpoint", async () => {
    const request = vi.fn(async () => Response.json(input));
    await podcastRecentResource(request, "en-US").fetch({
      signal: new AbortController().signal,
      validators: { etag: '"old"' },
    });
    expect(request).toHaveBeenCalledWith(
      "/api/podcast/recently-played",
      expect.objectContaining({
        headers: { "If-None-Match": '"old"' },
      }),
    );
  });
});
