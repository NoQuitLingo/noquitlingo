import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearLearningContext,
  emitLearningContextEvent,
  getCurrentLearningContext,
  subscribeLearningContextEvents,
} from "./learningContext";

describe("learningContext", () => {
  beforeEach(() => {
    clearLearningContext();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });

  it("emits a semantic reading linger event and exposes the current context", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLearningContextEvents(listener);

    const entry = emitLearningContextEvent({
      signature: "reading.linger.v1",
      module: "reading",
      sourceType: "epub",
      contentId: "epub:demo:12",
      contentTitle: "Demo Article",
      range: { kind: "sentence", start: 12, end: 14 },
      durationMs: 42000,
      occurredAt: "2026-05-10T10:00:00.000Z",
    });

    expect(entry.message).toBe(
      "[LearningContext] Reading: 用户在《Demo Article》第 12-14 句停留了 42 秒，可能正在仔细理解当前段落。",
    );
    expect(listener).toHaveBeenCalledWith(entry);
    expect(getCurrentLearningContext()).toEqual({
      current: entry,
      recent: [entry],
    });

    unsubscribe();
  });

  it("stops notifying listeners after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLearningContextEvents(listener);
    unsubscribe();

    emitLearningContextEvent({
      signature: "reading.visible_range.v1",
      module: "reading",
      range: { kind: "sentence", start: 3, end: 5 },
    });

    expect(listener).not.toHaveBeenCalled();
  });

  it("maps lookup events without requiring visible text payloads", () => {
    const entry = emitLearningContextEvent({
      signature: "reading.lookup.v1",
      module: "reading",
      contentTitle: "Demo Article",
      range: { kind: "sentence", start: 8, end: 8 },
      term: "nevertheless",
    });

    expect(entry.message).toBe(
      "[LearningContext] Reading: 用户在《Demo Article》第 8 句查询了 \"nevertheless\"。",
    );
  });
});
