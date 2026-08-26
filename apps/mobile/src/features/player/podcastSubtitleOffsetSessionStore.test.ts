import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearPodcastSubtitleOffsetsForAccount,
  getPodcastSubtitleOffset,
  resetPodcastSubtitleOffsetSessionStoreForTests,
  setPodcastSubtitleOffset,
  subscribePodcastSubtitleOffset,
} from "./podcastSubtitleOffsetSessionStore";

const scope = (accountScopeKey: string, episodeId: number) => ({
  accountScopeKey,
  episodeId,
});

describe("podcast subtitle offset session store", () => {
  beforeEach(() => {
    resetPodcastSubtitleOffsetSessionStoreForTests();
  });

  it("restores an episode offset after route remount without sharing it", () => {
    const episode42 = scope("account=1|backend=api-a", 42);

    setPodcastSubtitleOffset(episode42, 1.2);

    // A route remount reads the same module-scoped runtime entry.
    expect(getPodcastSubtitleOffset(episode42)).toBe(1.2);
    expect(
      getPodcastSubtitleOffset(scope("account=1|backend=api-a", 43)),
    ).toBe(0);
    expect(
      getPodcastSubtitleOffset(scope("account=2|backend=api-a", 42)),
    ).toBe(0);
  });

  it("notifies the mounted player when its offset changes", () => {
    const episode = scope("account=1|backend=api-a", 42);
    const listener = vi.fn();
    const unsubscribe = subscribePodcastSubtitleOffset(episode, listener);

    setPodcastSubtitleOffset(episode, 0.4);

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("can clear one account without changing another account", () => {
    const firstAccount = scope("account=1|backend=api-a", 42);
    const secondAccount = scope("account=2|backend=api-a", 42);
    setPodcastSubtitleOffset(firstAccount, 0.4);
    setPodcastSubtitleOffset(secondAccount, 0.8);

    clearPodcastSubtitleOffsetsForAccount(firstAccount.accountScopeKey);

    expect(getPodcastSubtitleOffset(firstAccount)).toBe(0);
    expect(getPodcastSubtitleOffset(secondAccount)).toBe(0.8);
  });

  it("bounds retained runtime entries with least-recently-used eviction", () => {
    for (let episodeId = 1; episodeId <= 32; episodeId += 1) {
      setPodcastSubtitleOffset(scope("account=1|backend=api-a", episodeId), 0.1);
    }
    getPodcastSubtitleOffset(scope("account=1|backend=api-a", 1));

    setPodcastSubtitleOffset(scope("account=1|backend=api-a", 33), 0.1);

    expect(
      getPodcastSubtitleOffset(scope("account=1|backend=api-a", 1)),
    ).toBe(0.1);
    expect(
      getPodcastSubtitleOffset(scope("account=1|backend=api-a", 2)),
    ).toBe(0);
    expect(
      getPodcastSubtitleOffset(scope("account=1|backend=api-a", 33)),
    ).toBe(0.1);
  });

  it("clamps to the existing Mobile range and step", () => {
    const episode = scope("account=1|backend=api-a", 42);

    setPodcastSubtitleOffset(episode, 9.04);
    expect(getPodcastSubtitleOffset(episode)).toBe(5);

    setPodcastSubtitleOffset(episode, -8.27);
    expect(getPodcastSubtitleOffset(episode)).toBe(-5);

    setPodcastSubtitleOffset(episode, 0.26);
    expect(getPodcastSubtitleOffset(episode)).toBe(0.3);
  });

  it("starts from zero after the in-memory runtime is reset", () => {
    const episode = scope("account=1|backend=api-a", 42);
    setPodcastSubtitleOffset(episode, -0.7);

    resetPodcastSubtitleOffsetSessionStoreForTests();

    expect(getPodcastSubtitleOffset(episode)).toBe(0);
  });
});
