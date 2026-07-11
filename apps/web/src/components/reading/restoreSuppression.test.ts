import { describe, expect, it } from "vitest";

import { scheduleRestoreSuppressionRelease } from "./restoreSuppression";

describe("scheduleRestoreSuppressionRelease", () => {
  it("releases suppression only after the timer and two animation frames", () => {
    const calls: boolean[] = [];
    const trackerRef = {
      current: {
        setProgressSuppressed: (suppressed: boolean) => calls.push(suppressed),
      },
    };
    const timers: Array<() => void> = [];
    const frames: Array<() => void> = [];
    const scheduler = {
      setTimeout: (callback: () => void) => {
        timers.push(callback);
        return 1;
      },
      clearTimeout: () => {},
      requestAnimationFrame: (callback: () => void) => {
        frames.push(callback);
        return 1;
      },
    };

    scheduleRestoreSuppressionRelease(trackerRef, scheduler);
    expect(calls).toEqual([]);

    timers[0]?.();
    expect(calls).toEqual([]);

    frames.shift()?.();
    expect(calls).toEqual([]);

    frames.shift()?.();
    expect(calls).toEqual([false]);
  });

  it("does not let queued release frames unsuppress a replacement tracker", () => {
    const originalCalls: boolean[] = [];
    const replacementCalls: boolean[] = [];
    const trackerRef = {
      current: {
        setProgressSuppressed: (suppressed: boolean) =>
          originalCalls.push(suppressed),
      },
    };
    const timers: Array<() => void> = [];
    const frames: Array<() => void> = [];
    const scheduler = {
      setTimeout: (callback: () => void) => {
        timers.push(callback);
        return 1;
      },
      clearTimeout: () => {},
      requestAnimationFrame: (callback: () => void) => {
        frames.push(callback);
        return frames.length;
      },
    };

    const cleanup = scheduleRestoreSuppressionRelease(trackerRef, scheduler);
    timers[0]?.();
    trackerRef.current = {
      setProgressSuppressed: (suppressed: boolean) =>
        replacementCalls.push(suppressed),
    };
    cleanup();

    expect(originalCalls).toEqual([false]);
    expect(replacementCalls).toEqual([]);

    while (frames.length > 0) {
      frames.shift()?.();
    }

    expect(originalCalls).toEqual([false]);
    expect(replacementCalls).toEqual([]);
  });
});
