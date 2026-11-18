import { afterEach, expect, it, vi } from "vitest";
import { ActiveUseClock } from "@lumoralingo/shared/telemetry";
import {
  bindMobileActiveUse,
  observeMobileActualAudio,
  setMobileActiveUseVisible,
} from "./invitationActivity";

let releaseBinding: (() => void) | undefined;
let releaseAudio: (() => void) | undefined;
afterEach(() => {
  releaseAudio?.();
  releaseAudio = undefined;
  releaseBinding?.();
  releaseBinding = undefined;
  setMobileActiveUseVisible(false);
  vi.restoreAllMocks();
});
function harness() {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const observeInterval = vi.fn();
  const clock = new ActiveUseClock(
    { counting: true, observeInterval, checkpoint() {} },
    () => true,
    () => now,
  );
  const read = vi.fn(() => ({
    epoch: "audio-a",
    sampledAtMs: 100_000 + now,
    actualPlayingMs: now,
  }));
  return {
    clock,
    read,
    observeInterval,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("waits for admission, then reuses status cadence without polling or replay", () => {
  const h = harness();
  const audio = observeMobileActualAudio(h.read, () => true);
  releaseAudio = audio.dispose;
  h.advance(100_000);
  audio.status(true);
  expect(h.read).not.toHaveBeenCalled();
  setMobileActiveUseVisible(true);
  releaseBinding = bindMobileActiveUse(h.clock);
  audio.status(true);
  h.read.mockClear();
  h.observeInterval.mockClear();
  for (let i = 0; i < 59; i++) {
    h.advance(500);
    audio.status(true);
  }
  expect(h.read).not.toHaveBeenCalled();
  h.advance(500);
  audio.status(true);
  expect(h.read).toHaveBeenCalledOnce();
  expect(h.observeInterval.mock.lastCall?.[0]).toEqual({
    elapsedMs: 30_000,
    foregroundActiveMs: 0,
    audioPlayingMs: 30_000,
  });
  // The 100 seconds before the admitted baseline were never consumed.
  expect(h.observeInterval).toHaveBeenCalledOnce();
});

it("rejects stale registration and late cleanup without displacing the current audio reader", () => {
  const h = harness();
  releaseBinding = bindMobileActiveUse(h.clock);
  let current = true;
  const old = observeMobileActualAudio(h.read, () => current);
  h.advance(10_000);
  old.dispose();
  current = false;
  const nextRead = vi.fn(() => ({
    epoch: "audio-b",
    sampledAtMs: 200_000,
    actualPlayingMs: 10_000,
  }));
  const next = observeMobileActualAudio(nextRead, () => true);
  releaseAudio = next.dispose;
  const stale = observeMobileActualAudio(h.read, () => false);
  const oldReadCount = h.read.mock.calls.length;
  old.dispose();
  old.status(false);
  stale.dispose();
  stale.checkpoint();
  next.checkpoint();
  expect(nextRead).toHaveBeenCalledTimes(2);
  expect(h.read).toHaveBeenCalledTimes(oldReadCount);
  const retirePrevious = releaseBinding;
  releaseBinding = bindMobileActiveUse(h.clock);
  retirePrevious(); // Cannot reset the newer binding.
  next.checkpoint();
  expect(nextRead).toHaveBeenCalledTimes(4);
});
