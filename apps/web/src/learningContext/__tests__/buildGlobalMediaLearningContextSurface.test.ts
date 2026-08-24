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
    expect(JSON.stringify(surface).toLowerCase()).not.toContain(
      "captionstream",
    );
  });

  it("captures the playback source and a bounded queue around the current episode", () => {
    const queue = Array.from({ length: 12 }, (_, index) => ({
      episode: { id: index + 1, title: `Episode ${index + 1}` },
      feed: { id: 70, title: "Context Feed" },
    }));

    const surface = buildGlobalMediaLearningContextSurface({
      currentEpisode: queue[9]!.episode,
      currentFeed: queue[9]!.feed,
      playback: {
        isPlaying: false,
        positionSec: 98,
        durationSec: 300,
        playbackRate: 1.5,
      },
      playbackSource: {
        mode: "playlist",
        playlistId: "focus-list",
        playlistName: "Focus List",
        entryPoint: "playlist",
        orderMode: "shuffle",
        sourceOrder: { progress_filter: "unfinished", query: "context" },
      },
      queue,
      queueIndex: 9,
    });

    expect(surface?.focus?.type).toBe("global_media");
    if (surface?.focus?.type !== "global_media") {
      throw new Error("Expected global media focus");
    }
    const focus = surface.focus as GlobalMediaLearningContextFocus;
    expect(focus).toMatchObject({
      playback: {
        isPlaying: false,
        positionSec: 98,
        durationSec: 300,
        playbackRate: 1.5,
      },
      playbackSource: {
        mode: "playlist",
        id: "focus-list",
        title: "Focus List",
        entryPoint: "playlist",
        orderMode: "shuffle",
        filter: { progress: "unfinished", query: "context" },
      },
      queue: { currentIndex: 9, itemCount: 12, complete: true },
    });
    expect(focus.queue?.items).toHaveLength(8);
    expect(focus.queue?.items.some((item) => item.index === 9)).toBe(true);
  });

  it("marks a server-resolved channel queue as partial instead of claiming one item", () => {
    const surface = buildGlobalMediaLearningContextSurface({
      currentEpisode: { id: 10, title: "Episode" },
      currentFeed: { id: 3, title: "Feed" },
      playback: { isPlaying: true, positionSec: 12, playbackRate: 1 },
      playbackSource: { mode: "channel", feedId: 3, feedTitle: "Feed" },
      queue: null,
    });

    const focus = surface?.focus as GlobalMediaLearningContextFocus;
    expect(focus.queue).toMatchObject({
      complete: false,
      items: [{ episodeId: "10", title: "Episode", feedTitle: "Feed" }],
    });
    expect(focus.queue?.currentIndex).toBeUndefined();
    expect(focus.queue?.itemCount).toBeUndefined();
  });
});
