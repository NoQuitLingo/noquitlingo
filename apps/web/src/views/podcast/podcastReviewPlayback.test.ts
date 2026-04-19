import { describe, expect, it } from "vitest";

import {
  getPodcastReviewEpisodeId,
  getPodcastReviewLoopWindow,
} from "./podcastReviewPlayback";

describe("getPodcastReviewEpisodeId", () => {
  it("does not turn missing values into episode 0", () => {
    expect(getPodcastReviewEpisodeId(null)).toBeNull();
    expect(
      getPodcastReviewEpisodeId({ metadata: {}, content_scope_id: undefined }),
    ).toBeNull();
    expect(getPodcastReviewEpisodeId({ metadata: { episode_id: "" } })).toBeNull();
  });

  it("prefers positive metadata ids and falls back to content scope ids", () => {
    expect(
      getPodcastReviewEpisodeId({
        metadata: { episode_id: "42" },
        content_scope_id: "7",
      }),
    ).toBe(42);

    expect(
      getPodcastReviewEpisodeId({
        metadata: {},
        content_scope_id: "7",
      }),
    ).toBe(7);
  });
});

describe("getPodcastReviewLoopWindow", () => {
  it("keeps replay within the current sentence plus a short tail", () => {
    expect(
      getPodcastReviewLoopWindow({
        start_time_seconds: 12.5,
        end_time_seconds: 15,
      }),
    ).toEqual({
      startTime: 12.5,
      stopTime: 17,
    });
  });

  it("returns null when timing is incomplete", () => {
    expect(
      getPodcastReviewLoopWindow({
        start_time_seconds: null,
        end_time_seconds: 15,
      }),
    ).toBeNull();
  });
});
