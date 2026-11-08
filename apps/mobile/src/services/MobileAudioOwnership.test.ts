import { describe, expect, it, vi } from "vitest";

import { mobileAudioOwnership } from "./MobileAudioOwnership";

describe("MobileAudioOwnershipCoordinator", () => {
  it("stops the prior owner and fences its late release", async () => {
    await mobileAudioOwnership.stopActive();
    const currentDuringHandoff: boolean[] = [];
    const stopPodcast = vi.fn(() => {
      currentDuringHandoff.push(podcast.isCurrent());
    });
    const podcast = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast:42",
      beforeRetire: () => {
        currentDuringHandoff.push(podcast.isCurrent());
      },
      stop: stopPodcast,
    });
    const audiobook = await mobileAudioOwnership.claim({
      kind: "audiobook-normal",
      ownerId: "audiobook:book:chapter-a",
      stop: vi.fn(),
    });

    expect(stopPodcast).toHaveBeenCalledOnce();
    expect(currentDuringHandoff).toEqual([true, false]);
    expect(podcast.isCurrent()).toBe(false);
    podcast.release();
    expect(currentDuringHandoff).toEqual([true, false]);
    expect(audiobook.isCurrent()).toBe(true);
    expect(mobileAudioOwnership.getSnapshot()).toMatchObject({
      kind: "audiobook-normal",
      ownerId: "audiobook:book:chapter-a",
    });
  });

  it("fences overlapping claims from the same process owner without stopping it", async () => {
    await mobileAudioOwnership.stopActive();
    const stop = vi.fn();
    const older = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast-normal",
      stop,
    });
    const newer = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast-normal",
      stop,
    });

    expect(stop).not.toHaveBeenCalled();
    expect(older.isCurrent()).toBe(false);
    older.release();
    expect(newer.isCurrent()).toBe(true);
  });

  it("keeps optional measurement failure out of playback retirement", async () => {
    await mobileAudioOwnership.stopActive();
    const stop = vi.fn();
    const lease = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast-normal",
      stop,
      beforeRetire: () => {
        throw new Error("optional measurement failed");
      },
    });
    await mobileAudioOwnership.stopActive();
    expect(lease.isCurrent()).toBe(false);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("pauses for dictation without unloading or retiring playback", async () => {
    await mobileAudioOwnership.stopActive();
    const pause = vi.fn();
    const stop = vi.fn();
    const lease = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast:dictation",
      pause,
      stop,
    });

    await mobileAudioOwnership.pauseActive();

    expect(pause).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    expect(lease.isCurrent()).toBe(true);
    lease.release();
  });

  it("revokes active playback at an account handoff", async () => {
    await mobileAudioOwnership.stopActive();
    const stop = vi.fn();
    const lease = await mobileAudioOwnership.claim({
      kind: "unified-intensive",
      ownerId: "intensive:audiobook:chapter-a",
      stop,
    });

    await mobileAudioOwnership.stopActive();

    expect(stop).toHaveBeenCalledOnce();
    expect(lease.isCurrent()).toBe(false);
    expect(mobileAudioOwnership.getSnapshot()).toBeNull();
  });
});
