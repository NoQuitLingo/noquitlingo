import { expect, it, vi } from "vitest";
import { ActiveUseClock } from "./activeUse";
import { UsageActivityBridge } from "./activity";

function harness() {
  let now = 0;
  let active = 0;
  const observeInterval = vi.fn((window: { foregroundActiveMs: number }) => {
    active += window.foregroundActiveMs;
  });
  const bridge = new UsageActivityBridge(() => now);
  const clock = new ActiveUseClock(
    { counting: true, observeInterval, checkpoint() {} },
    () => true,
    () => now,
  );
  bridge.setVisible(true);
  return {
    bridge,
    clock,
    observeInterval,
    total: () => active,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("counts only ready foreground activity, caps idle, and coalesces gesture bursts", () => {
  const h = harness();
  const unbind = h.bridge.bind(h.clock);
  const foreground = h.bridge.beginForeground(() => true);
  h.advance(10_000);
  foreground.ready();
  h.advance(15_000);
  foreground.interact();
  expect(h.total()).toBe(15_000);
  const samples = h.observeInterval.mock.calls.length;
  for (let i = 0; i < 100; i++) foreground.interact();
  expect(h.observeInterval).toHaveBeenCalledTimes(samples);
  h.advance(50_000);
  foreground.dispose();
  expect(h.total()).toBe(45_000); // 30 more active seconds, not 50 idle seconds.
  expect(h.bridge.stoppingPoint().learning).toBe(false);
  unbind();
});

it("does not backfill pre-admission or long-idle retained foreground time", () => {
  const h = harness();
  const foreground = h.bridge.beginForeground(() => true);
  foreground.ready();
  h.advance(120_000);
  const unbind = h.bridge.bind(h.clock);
  h.advance(10_000);
  foreground.interact();
  expect(h.total()).toBe(0);
  h.advance(5_000);
  foreground.dispose();
  expect(h.total()).toBe(5_000);
  unbind();
});

it("ignores stale foreground callbacks and pauses while not visible", () => {
  const h = harness();
  const unbind = h.bridge.bind(h.clock);
  let current = true;
  const old = h.bridge.beginForeground(() => current);
  old.ready();
  h.advance(5_000);
  old.dispose();
  current = false;
  const next = h.bridge.beginForeground(() => true);
  next.ready();
  old.dispose();
  old.interact();
  expect(h.bridge.stoppingPoint().learning).toBe(true);
  h.advance(5_000);
  h.bridge.setVisible(false);
  h.advance(20_000);
  next.dispose();
  expect(h.total()).toBe(10_000);
  unbind();
});

it("publishes playback boundaries but not progress and treats unknown playback as busy", () => {
  const h = harness();
  const listener = vi.fn();
  h.bridge.subscribe(listener);
  const audio = h.bridge.observeAudio(
    () => null,
    () => true,
  );
  expect(h.bridge.stoppingPoint().audioBusy).toBe(true);
  expect(h.bridge.stoppingPoint().playing).toBe(false);
  audio.status(true);
  const publications = listener.mock.calls.length;
  for (let i = 0; i < 100; i++) {
    h.advance(500);
    audio.status(true);
  }
  expect(listener).toHaveBeenCalledTimes(publications);
  audio.status(false, true);
  expect(h.bridge.stoppingPoint().playing).toBe(false);
  expect(h.bridge.stoppingPoint().audioBusy).toBe(true);
  audio.status(false, false);
  expect(h.bridge.stoppingPoint().audioBusy).toBe(false);
  expect(listener).toHaveBeenCalledTimes(publications + 2);
  audio.dispose();
});
