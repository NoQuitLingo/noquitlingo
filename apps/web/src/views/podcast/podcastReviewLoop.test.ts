import { describe, expect, it, vi } from "vitest";

import { bindPodcastReviewLoop } from "./podcastReviewLoop";

class FakeAudioElement {
  currentTime = 0;
  listeners = new Map<string, Set<() => void>>();
  play = vi.fn(async () => undefined);

  addEventListener(event: string, listener: () => void) {
    const existing = this.listeners.get(event) || new Set<() => void>();
    existing.add(listener);
    this.listeners.set(event, existing);
  }

  removeEventListener(event: string, listener: () => void) {
    this.listeners.get(event)?.delete(listener);
  }

  dispatch(event: string) {
    for (const listener of this.listeners.get(event) || []) {
      listener();
    }
  }
}

describe("bindPodcastReviewLoop", () => {
  it("restarts from the loop start when playback reaches the loop stop", async () => {
    const audio = new FakeAudioElement();
    const segmentStartAtRef = { current: 12.5 };
    const segmentStopAtRef = { current: 17 };

    const cleanup = bindPodcastReviewLoop(
      audio,
      segmentStartAtRef,
      segmentStopAtRef,
    );

    audio.currentTime = 17.01;
    audio.dispatch("timeupdate");

    expect(audio.currentTime).toBe(12.5);
    expect(audio.play).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it("restarts from the loop start when media ends before the loop resets", async () => {
    const audio = new FakeAudioElement();
    const segmentStartAtRef = { current: 8 };
    const segmentStopAtRef = { current: 10 };

    const cleanup = bindPodcastReviewLoop(
      audio,
      segmentStartAtRef,
      segmentStopAtRef,
    );

    audio.currentTime = 10;
    audio.dispatch("ended");

    expect(audio.currentTime).toBe(8);
    expect(audio.play).toHaveBeenCalledTimes(1);

    cleanup();
  });
});
