import { describe, expect, it } from "vitest";
import type { MediaLearningContextFocus } from "@lumoralingo/shared";

import { buildMediaLearningContextSurface } from "../buildMediaLearningContextSurface";

describe("buildMediaLearningContextSurface", () => {
  it("builds bounded media context around active segment", () => {
    const surface = buildMediaLearningContextSurface({
      sourceType: "podcast",
      contentId: "episode-1",
      content: {
        id: "episode-1",
        title: "Episode",
        metadata: {
          feed_title: "Feed",
          fullTranscript: "should not appear",
        },
      },
      playback: {
        isPlaying: true,
        positionSec: 34.2,
        durationSec: 900,
        playbackRate: 1,
      },
      activeSegmentIndex: 20,
      segments: Array.from({ length: 40 }, (_, index) => ({
        index,
        text: `Segment ${index}`,
        sentences: [`Segment ${index}`],
        startTime: index,
        endTime: index + 0.8,
      })),
      studyBasket: {
        count: 8,
        recentItems: Array.from({ length: 8 }, (_, index) => ({
          id: `item-${index}`,
          term: `term-${index}`,
        })),
      },
    });

    expect(surface?.kind).toBe("media");
    expect(surface?.focus?.type).toBe("media");
    if (surface?.focus?.type !== "media") {
      throw new Error("Expected media focus");
    }
    const focus = surface.focus as MediaLearningContextFocus;
    expect(focus.activeSegment?.index).toBe(20);
    expect(focus.surroundingSegments).toHaveLength(7);
    expect(focus.studyBasket?.recentItems).toHaveLength(5);
    expect(focus.playback.isPlaying).toBe(true);
    expect(JSON.stringify(surface).toLowerCase()).not.toContain("fulltranscript");
  });
});
