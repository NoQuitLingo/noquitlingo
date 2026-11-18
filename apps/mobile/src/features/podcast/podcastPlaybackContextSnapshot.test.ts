import { act, cleanup, renderHook } from "@testing-library/react-native/pure";
import type { PodcastEpisode } from "@lumoralingo/api";
import { afterEach, describe, expect, it } from "vitest";

import {
  getPodcastPlaybackContextSnapshot,
  publishPodcastPlaybackContextSnapshot,
  resetPodcastPlaybackContextSnapshot,
  usePodcastPlaybackContextSnapshot,
} from "./podcastPlaybackContextSnapshot";

afterEach(() => {
  cleanup();
  resetPodcastPlaybackContextSnapshot();
});

describe("Podcast playback context snapshots", () => {
  it("copies at publication and provides stable immutable reads", () => {
    const queue = [{ id: 1 } as PodcastEpisode];
    const context = { mode: "playlist" as const, playlistId: "one", queue };
    publishPodcastPlaybackContextSnapshot(context);
    const first = getPodcastPlaybackContextSnapshot();
    expect(getPodcastPlaybackContextSnapshot()).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    context.playlistId = "changed";
    queue.push({ id: 2 } as PodcastEpisode);
    expect(first.mode).toBe("playlist");
    if (first.mode !== "playlist") throw new Error("Expected playlist");
    expect(first.playlistId).toBe("one");
    expect(first.queue).toHaveLength(1);
    expect(Object.isFrozen(first.queue)).toBe(true);
    expect(first.queue?.[0]).toBe(queue[0]);
    publishPodcastPlaybackContextSnapshot(context);
    expect(getPodcastPlaybackContextSnapshot()).not.toBe(first);
  });

  it("notifies mounted readers on publish and reset", () => {
    const view = renderHook(usePodcastPlaybackContextSnapshot);
    act(() =>
      publishPodcastPlaybackContextSnapshot({ mode: "channel", feedId: 7 }),
    );
    expect(view.result.current).toMatchObject({ mode: "channel", feedId: 7 });
    expect(view.result.current).toBe(getPodcastPlaybackContextSnapshot());
    act(() => resetPodcastPlaybackContextSnapshot());
    expect(view.result.current).toEqual({ mode: "single" });
    view.unmount();
    publishPodcastPlaybackContextSnapshot({
      mode: "single",
      sourceName: "New source",
    });
    expect(getPodcastPlaybackContextSnapshot().sourceName).toBe("New source");
  });
});
