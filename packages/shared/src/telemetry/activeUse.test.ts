import { describe, expect, it, vi } from "vitest";
import { ActiveUseClock } from "./activeUse";

function harness() {
  let time = 0;
  let admitted = true;
  let counting = true;
  const observeInterval = vi.fn();
  const clock = new ActiveUseClock(
    {
      get counting() {
        return counting;
      },
      observeInterval,
      checkpoint: vi.fn(),
    },
    () => admitted,
    () => time,
  );
  clock.setVisible(true);
  return {
    clock,
    observeInterval,
    advance: (ms: number) => {
      time += ms;
    },
    now: () => time,
    admit: (value: boolean) => {
      admitted = value;
    },
    counting: (value: boolean) => {
      counting = value;
    },
    total: () =>
      observeInterval.mock.calls.reduce(
        (sum, [window]) =>
          sum + Math.max(window.foregroundActiveMs, window.audioPlayingMs),
        0,
      ),
  };
}

describe("event-driven local active-use windows", () => {
  it("excludes loading, idle, hidden and unobserved foreground time", () => {
    const h = harness();
    const screen = h.clock.beginForeground();
    h.advance(2_000);
    screen.ready();
    h.advance(10_000);
    screen.checkpoint();
    h.advance(28_000);
    screen.checkpoint();
    expect(h.total()).toBe(28_000); // Ready at 2s; initial interaction expires at 30s.
    h.advance(100_000);
    screen.interact();
    h.advance(10_000);
    screen.checkpoint();
    h.clock.setVisible(false);
    h.advance(3_600_000);
    screen.checkpoint();
    expect(h.total()).toBe(38_000);
    h.clock.setVisible(true);
    screen.interact();
    h.advance(120_000); // No foreground event delivery; do not infer idle usage.
    screen.checkpoint();
    expect(h.total()).toBe(38_000);
  });

  it("reconciles actual background playback without overlap or JS ticks", () => {
    const h = harness();
    h.clock.beginForeground().ready();
    let played = 0;
    h.clock.attachAudio(() => ({
      epoch: "a",
      sampledAtMs: 100_000 + h.now(),
      actualPlayingMs: played,
    }));
    h.advance(20_000);
    played = 20_000;
    h.clock.setVisible(false);
    expect(h.total()).toBe(20_000); // Not 40s of foreground + audio.
    h.advance(180_000); // Native paused/buffered for 120s while JS was suspended.
    played += 60_000;
    h.clock.setVisible(true);
    expect(h.observeInterval.mock.lastCall?.[0]).toEqual({
      elapsedMs: 180_000,
      foregroundActiveMs: 0,
      audioPlayingMs: 60_000,
    });
    expect(h.total()).toBe(80_000);
  });

  it("brackets foreground inside native windows instead of equating clock origins", () => {
    const h = harness();
    h.clock.beginForeground().ready();
    h.clock.attachAudio(() => {
      h.advance(5);
      const snapshot = {
        epoch: "a",
        sampledAtMs: 80_000 + h.now(),
        actualPlayingMs: h.now(),
      };
      h.advance(5);
      return snapshot;
    });
    h.advance(1_000);
    h.clock.checkpoint();
    expect(h.observeInterval.mock.lastCall?.[0]).toEqual({
      elapsedMs: 1_010,
      foregroundActiveMs: 1_000,
      audioPlayingMs: 1_010,
    });
  });

  it("bounds fractional JS foreground time to integer native windows without losing valid audio", () => {
    const h = harness();
    h.clock.beginForeground().ready();
    h.advance(0.1);
    let nativeAt = 100_000;
    let played = 0;
    h.clock.attachAudio(() => {
      const snapshot = {
        epoch: "a",
        sampledAtMs: nativeAt,
        actualPlayingMs: played,
      };
      h.advance(0.1);
      return snapshot;
    });
    h.advance(1_000.6);
    nativeAt = 101_000;
    played = 1_000;
    h.clock.checkpoint();
    expect(h.observeInterval.mock.lastCall?.[0]).toEqual({
      elapsedMs: 1_000,
      foregroundActiveMs: 1_000,
      audioPlayingMs: 1_000,
    });
  });

  it("does not backfill failed reads, rejected windows or a replacement epoch", () => {
    const h = harness();
    const screen = h.clock.beginForeground();
    screen.ready();
    let failed = false;
    let epoch = "a";
    let played = 0;
    h.clock.attachAudio(() => {
      if (failed) throw new Error("native unavailable");
      return { epoch, sampledAtMs: 100_000 + h.now(), actualPlayingMs: played };
    });
    h.advance(10_000);
    played = 10_000;
    failed = true;
    h.clock.checkpoint(); // Foreground-only fallback.
    expect(h.total()).toBe(10_000);
    h.advance(10_000);
    played = 20_000;
    failed = false;
    h.clock.checkpoint(); // Recovery baseline only.
    h.advance(10_000);
    played = 30_000;
    h.clock.checkpoint();
    expect(h.total()).toBe(20_000);
    h.advance(1_000);
    played = 29_000; // Reject a regressing total, including foreground.
    h.clock.checkpoint();
    h.advance(1_000);
    played = 32_000;
    h.clock.checkpoint(); // Fresh baseline only, not the earlier discarded time.
    h.advance(1_000);
    played = 33_000;
    h.clock.checkpoint();
    expect(h.total()).toBe(21_000);
    epoch = "replacement";
    played = 33_000;
    h.advance(1_000);
    h.clock.checkpoint(); // Never adopt its lifetime total.
    expect(h.total()).toBe(21_000);
  });

  it("retires pending and late-owner windows at context changes or expiry", () => {
    const h = harness();
    let expireDuringRead = false;
    const read = vi.fn(() => {
      if (expireDuringRead) h.admit(false);
      return {
        epoch: "a",
        sampledAtMs: 100_000 + h.now(),
        actualPlayingMs: h.now(),
      };
    });
    const old = h.clock.attachAudio(read);
    h.advance(10_000);
    expireDuringRead = true;
    old.checkpoint();
    expect(h.total()).toBe(0);
    h.clock.reset();
    h.admit(true);
    expireDuringRead = false;
    h.clock.attachAudio(() => ({
      epoch: "new",
      sampledAtMs: 100_000 + h.now(),
      actualPlayingMs: h.now(),
    }));
    const reads = read.mock.calls.length;
    old.dispose();
    old.checkpoint();
    h.advance(5_000);
    h.clock.checkpoint();
    expect(read).toHaveBeenCalledTimes(reads);
    expect(h.total()).toBe(5_000);
  });

  it("stops all native reads once eligibility or a Settings decision retires counting", () => {
    const h = harness();
    const read = vi.fn(() => ({
      epoch: "a",
      sampledAtMs: h.now(),
      actualPlayingMs: h.now(),
    }));
    h.clock.attachAudio(read);
    h.counting(false);
    h.advance(10_000);
    h.clock.checkpoint();
    h.clock.setVisible(false);
    h.clock.setVisible(true);
    expect(read).toHaveBeenCalledOnce();
    expect(h.total()).toBe(0);
  });
});
