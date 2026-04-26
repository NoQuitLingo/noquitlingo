import { describe, expect, it } from "vitest";

import {
  getPodcastPlayerPrimaryActions,
  PODCAST_PLAYBACK_SPEED_OPTIONS,
} from "./playerControls";

describe("podcast player controls", () => {
  it("keeps speed as one compact primary action", () => {
    const actions = getPodcastPlayerPrimaryActions({ playbackRate: 1.25 });

    expect(actions).toEqual([
      {
        key: "speed",
        label: "Speed",
        value: "1.25x",
        enabled: true,
      },
    ]);
  });

  it("keeps detailed speed choices in the speed sheet", () => {
    expect(PODCAST_PLAYBACK_SPEED_OPTIONS).toEqual([
      0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
    ]);
  });
});
