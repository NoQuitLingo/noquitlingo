import { describe, expect, it, vi } from "vitest";

import { mobileAudioOwnership } from "./MobileAudioOwnership";

describe("MobileAudioOwnershipCoordinator", () => {
  it("stops the prior owner and fences its late release", async () => {
    await mobileAudioOwnership.stopActive();
    const stopPodcast = vi.fn();
    const podcast = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast:42",
      stop: stopPodcast,
    });
    const audiobook = await mobileAudioOwnership.claim({
      kind: "audiobook-normal",
      ownerId: "audiobook:book:chapter-a",
      stop: vi.fn(),
    });

    expect(stopPodcast).toHaveBeenCalledOnce();
    expect(podcast.isCurrent()).toBe(false);
    podcast.release();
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
