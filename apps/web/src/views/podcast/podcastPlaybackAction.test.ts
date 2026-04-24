import { describe, expect, it } from "vitest";

import { resolvePodcastEpisodePlayAction } from "./podcastPlaybackAction";

describe("resolvePodcastEpisodePlayAction", () => {
  it("loads a new episode when the clicked episode is not current", () => {
    expect(
      resolvePodcastEpisodePlayAction({
        clickedEpisodeId: 2,
        currentEpisodeId: 1,
        playbackErrorEpisodeId: null,
      }),
    ).toBe("load");
  });

  it("toggles the current episode when playback is healthy", () => {
    expect(
      resolvePodcastEpisodePlayAction({
        clickedEpisodeId: 7,
        currentEpisodeId: 7,
        playbackErrorEpisodeId: null,
      }),
    ).toBe("toggle");
  });

  it("reloads the current episode when the previous play attempt failed", () => {
    expect(
      resolvePodcastEpisodePlayAction({
        clickedEpisodeId: 7,
        currentEpisodeId: 7,
        playbackErrorEpisodeId: 7,
      }),
    ).toBe("load");
  });
});
