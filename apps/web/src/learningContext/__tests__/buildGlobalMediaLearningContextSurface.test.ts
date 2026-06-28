import { describe, expect, it } from "vitest";
import type { GlobalMediaLearningContextFocus } from "@lumoralingo/shared";

import { buildGlobalMediaLearningContextSurface } from "../buildGlobalMediaLearningContextSurface";

describe("buildGlobalMediaLearningContextSurface", () => {
  it("builds global media context without full caption streams", () => {
    const surface = buildGlobalMediaLearningContextSurface({
      currentEpisode: {
        id: 10,
        title: "Episode",
      },
      currentFeed: {
        id: 3,
        title: "Feed",
      },
      playback: {
        isPlaying: true,
        positionSec: 12,
        durationSec: 60,
        playbackRate: 1.25,
      },
      liveCaptions: {
        partialText: "partial",
        recentSegments: ["one", "two", "three", "four", "five", "six"],
        captionStream: ["should not appear"],
      } as never,
    });

    expect(surface?.kind).toBe("global_media");
    expect(surface?.focus?.type).toBe("global_media");
    if (surface?.focus?.type !== "global_media") {
      throw new Error("Expected global media focus");
    }
    const focus = surface.focus as GlobalMediaLearningContextFocus;
    expect(focus.liveCaption?.recentText).toHaveLength(5);
    expect(focus.playback.isPlaying).toBe(true);
    expect(JSON.stringify(surface).toLowerCase()).not.toContain("captionstream");
  });
});
