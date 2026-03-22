import { describe, expect, it } from "vitest";

import {
  clampReplayCount,
  createReplayTask,
  isOutsideReplayWindow,
  tickReplayTask,
} from "./focusReplayController";

describe("clampReplayCount", () => {
  it("clamps replay count into [0,5]", () => {
    expect(clampReplayCount(-3)).toBe(0);
    expect(clampReplayCount(2)).toBe(2);
    expect(clampReplayCount(99)).toBe(5);
  });
});

describe("tickReplayTask", () => {
  it("loops sentence until remaining loops reach zero", () => {
    const task = createReplayTask({
      sentenceIndex: 12,
      startTime: 10,
      endTime: 12,
      loops: 2,
    });
    if (!task) {
      throw new Error("task should not be null");
    }

    const step1 = tickReplayTask({
      task,
      currentTime: 12.02,
      nowMs: 1000,
      guardUntilMs: 0,
    });
    expect(step1.seekTo).toBe(10);
    expect(step1.task?.remainingLoops).toBe(1);

    const step2 = tickReplayTask({
      task: step1.task,
      currentTime: 12.05,
      nowMs: 1300,
      guardUntilMs: step1.guardUntilMs,
    });
    expect(step2.seekTo).toBeNull();
    expect(step2.task).toBeNull();
  });
});

describe("isOutsideReplayWindow", () => {
  it("detects manual seek outside active replay segment", () => {
    const task = createReplayTask({
      sentenceIndex: 1,
      startTime: 20,
      endTime: 25,
      loops: 2,
    });
    if (!task) {
      throw new Error("task should not be null");
    }

    expect(isOutsideReplayWindow(task, 22)).toBe(false);
    expect(isOutsideReplayWindow(task, 30)).toBe(true);
  });
});
