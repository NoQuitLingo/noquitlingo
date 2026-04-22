import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { readingApi } = vi.hoisted(() => ({
  readingApi: {
    startSession: vi.fn(),
    sendHeartbeat: vi.fn(),
    endSession: vi.fn(),
    recordWordClick: vi.fn(),
  },
}));

vi.mock("@lumoralingo/api", () => ({
  readingApi,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const originalConsoleLog = console.log;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  });
const consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});

afterAll(() => {
  consoleErrorSpy.mockRestore();
  consoleLogSpy.mockImplementation(originalConsoleLog);
  consoleLogSpy.mockRestore();
});

import { useReadingTracker } from "../../../../../packages/shared/src/hooks/useReadingTracker";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("useReadingTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    readingApi.startSession.mockReset();
    readingApi.sendHeartbeat.mockReset();
    readingApi.endSession.mockReset();
    readingApi.recordWordClick.mockReset();
    readingApi.startSession.mockResolvedValue({ success: true, session_id: 42 });
    readingApi.sendHeartbeat.mockResolvedValue({ success: true });
    readingApi.endSession.mockResolvedValue({ success: true });
    readingApi.recordWordClick.mockResolvedValue({ success: true });
  });

  it("sends the current visible sentence index in heartbeat and end-session payloads", async () => {
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D.", "E.", "F.", "G.", "H."],
      });

      return null;
    }

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<Harness />);
      await flushPromises();
    });

    act(() => {
      trackerApi.onSentenceView(7);
    });

    await act(async () => {
      vi.advanceTimersByTime(10000);
      await flushPromises();
    });

    await act(async () => {
      tree.unmount();
      await flushPromises();
    });

    expect(readingApi.sendHeartbeat).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 42,
        current_sentence_index: 7,
        max_sentence_reached: 7,
      }),
    );
    expect(readingApi.endSession).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 42,
        current_sentence_index: 7,
        max_sentence_reached: 7,
      }),
    );
  });
});
