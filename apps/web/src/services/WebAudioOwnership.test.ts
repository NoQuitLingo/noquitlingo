import { describe, expect, it, vi } from "vitest";

import { webAudioOwnership } from "./WebAudioOwnership";

describe("webAudioOwnership", () => {
  it("keeps an unowned external-store snapshot referentially stable", () => {
    webAudioOwnership.retireActive();

    expect(webAudioOwnership.getSnapshot()).toBe(
      webAudioOwnership.getSnapshot(),
    );
  });

  it("publishes a replacement before stopping the displaced owner", async () => {
    webAudioOwnership.retireActive();
    let ownerSeenDuringStop: string | null = null;
    let currentAtCheckpoint = false;
    const first = webAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast-normal",
      beforeRetire: () => {
        currentAtCheckpoint = first.isCurrent();
      },
      stop: () => {
        ownerSeenDuringStop = webAudioOwnership.getSnapshot().ownerId;
        first.release();
      },
    });

    const second = webAudioOwnership.claim({
      kind: "audiobook-normal",
      ownerId: "audiobook-normal",
      stop: vi.fn(),
    });
    await Promise.resolve();

    expect(currentAtCheckpoint).toBe(true);
    expect(ownerSeenDuringStop).toBe("audiobook-normal");
    expect(second.isCurrent()).toBe(true);
    expect(webAudioOwnership.getSnapshot().kind).toBe("audiobook-normal");
    second.release();
  });

  it("rotates a same-owner generation without stopping its physical handle", () => {
    webAudioOwnership.retireActive();
    const stop = vi.fn();
    const first = webAudioOwnership.claim({
      kind: "audiobook-normal",
      ownerId: "audiobook-normal",
      stop,
    });
    const second = webAudioOwnership.claim({
      kind: "audiobook-normal",
      ownerId: "audiobook-normal",
      stop,
    });

    first.release();
    expect(stop).not.toHaveBeenCalled();
    expect(second.isCurrent()).toBe(true);
    second.release();
  });

  it("restores displaced owner visibility without reviving a stale lease", async () => {
    webAudioOwnership.retireActive();
    const first = webAudioOwnership.claim({
      kind: "audiobook-normal",
      ownerId: "audiobook-normal",
      stop: vi.fn(),
    });
    const intensive = webAudioOwnership.claim({
      kind: "intensive",
      ownerId: "intensive:audiobook:track",
      stop: vi.fn(),
    });
    await Promise.resolve();

    intensive.release({ restoreDisplaced: true });

    expect(webAudioOwnership.getSnapshot().kind).toBe("audiobook-normal");
    expect(first.isCurrent()).toBe(false);
    first.release();
    expect(webAudioOwnership.getSnapshot().kind).toBe("audiobook-normal");
    webAudioOwnership.retireActive();
  });

  it("withdraws ownership synchronously on runtime retirement", () => {
    webAudioOwnership.retireActive();
    const stop = vi.fn();
    webAudioOwnership.claim({
      kind: "intensive",
      ownerId: "intensive:audiobook:track",
      stop,
    });

    webAudioOwnership.retireActive();

    expect(webAudioOwnership.getSnapshot().ownerId).toBeNull();
    expect(stop).toHaveBeenCalledOnce();
  });
});
