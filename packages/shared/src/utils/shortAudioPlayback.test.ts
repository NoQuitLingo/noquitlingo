import { expect, it, vi } from "vitest";
import { claimShortAudio } from "./shortAudioPlayback";

it("stops the previous short player synchronously, waits for native stop and fences stale cleanup", async () => {
  let finishStop!: () => void;
  const stopped = new Promise<void>((resolve) => {
    finishStop = resolve;
  });
  const stopFirst = vi.fn(() => stopped);
  const first = claimShortAudio(stopFirst);
  const stopSecond = vi.fn();
  const second = claimShortAudio(stopSecond);
  expect(stopFirst).toHaveBeenCalledTimes(1);
  expect(first.isCurrent()).toBe(false);
  first.release();
  expect(second.isCurrent()).toBe(true);
  let ready = false;
  void second.ready.then(() => {
    ready = true;
  });
  await Promise.resolve();
  expect(ready).toBe(false);
  finishStop();
  await second.ready;
  expect(ready).toBe(true);
  second.release();
  const third = claimShortAudio(vi.fn());
  expect(stopSecond).not.toHaveBeenCalled();
  third.release();
});
