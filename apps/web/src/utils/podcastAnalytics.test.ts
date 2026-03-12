import { describe, expect, it } from "vitest";

import { buildPodcastPlayPauseEvent } from "./podcastAnalytics";

describe("podcastAnalytics", () => {
  it("builds a play event with podcast identity", () => {
    expect(buildPodcastPlayPauseEvent(42, "play")).toEqual({
      event_name: "podcast_play_pause",
      module: "podcast",
      action: "play",
      source_type: "podcast",
      content_id: "42",
    });
  });
});
