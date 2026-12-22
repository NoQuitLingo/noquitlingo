import * as React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { contentProgressApi } = vi.hoisted(() => ({
  contentProgressApi: {
    putProgress: vi.fn(),
    postActivity: vi.fn(),
  },
}));

vi.mock("@noquitlingo/api", async () => ({
  contentProgressApi,
  ...(await import("../../../api/src/requestDeadline")),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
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

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

import { setPlatformAdapter } from "../platform/adapter";
import { useReadingTracker } from "./useReadingTracker";
import { createReadingProgressBinding } from "../utils/readingProgressBinding";
import { createCacheScope } from "../clientCache/identity";
const binding = createReadingProgressBinding(
  createCacheScope("https://reader.test", "a"),
  () => true,
);

const flushPromises = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe("useReadingTracker progress suppression", () => {
  const storageData = new Map<string, string>();
  const storageAdapter = {
    getItem: vi.fn(async (key: string) => storageData.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storageData.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storageData.delete(key);
    }),
  };

  let tracker: ReturnType<typeof useReadingTracker> | null = null;

  function Harness({
    initialProgressSuppressed = false,
  }: {
    initialProgressSuppressed?: boolean;
  }) {
    tracker = useReadingTracker({
      binding,
      articleId: "epub:book:1",
      articleTitle: "Book",
      sentences: ["One.", "Two.", "Three.", "Four.", "Five.", "Six."],
      sourceType: "epub",
      initialProgressSuppressed,
    });
    return null;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    storageData.clear();
    storageAdapter.getItem.mockClear();
    storageAdapter.setItem.mockClear();
    storageAdapter.removeItem.mockClear();
    contentProgressApi.putProgress.mockReset();
    contentProgressApi.postActivity.mockReset();
    contentProgressApi.putProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 1 },
      is_completed: false,
    });
    contentProgressApi.postActivity.mockResolvedValue({ ok: true });
    setPlatformAdapter({
      visibility: {
        onVisibilityChange: () => () => {},
      },
      storage: storageAdapter,
    });
    tracker = null;
  });

  it("does not write top-anchor progress while initial restore is suppressed", async () => {
    let tree: ReturnType<typeof create> | null = null;
    try {
      await act(async () => {
        tree = create(<Harness initialProgressSuppressed />);
        await flushPromises();
      });

      await act(async () => {
        tracker?.onSentenceView(0);
        vi.advanceTimersByTime(1500);
        await flushPromises();
      });

      expect(contentProgressApi.putProgress).not.toHaveBeenCalled();

      await act(async () => {
        tracker?.setProgressSuppressed(false);
        tracker?.onSentenceView(4);
        vi.advanceTimersByTime(1500);
        await flushPromises();
      });

      expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
        {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: { kind: "sentence", index: 4 },
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      act(() => {
        tree?.unmount();
      });
      vi.useRealTimers();
    }
  });

  it("does not let a suppressed top anchor replace pending real progress", async () => {
    let tree: ReturnType<typeof create> | null = null;
    try {
      await act(async () => {
        tree = create(<Harness />);
        await flushPromises();
      });

      await act(async () => {
        tracker?.onSentenceView(4);
        tracker?.setProgressSuppressed(true);
        tracker?.onSentenceView(0);
        tracker?.setProgressSuppressed(false);
        await flushPromises();
      });

      expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
        {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: { kind: "sentence", index: 4 },
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(contentProgressApi.putProgress).not.toHaveBeenCalledWith(
        {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: { kind: "sentence", index: 0 },
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      act(() => {
        tree?.unmount();
      });
      vi.useRealTimers();
    }
  });

  it("does not re-suppress an article after restore suppression is released", async () => {
    let tree: ReturnType<typeof create> | null = null;
    try {
      await act(async () => {
        tree = create(<Harness initialProgressSuppressed />);
        await flushPromises();
      });

      await act(async () => {
        tracker?.setProgressSuppressed(false);
      });

      await act(async () => {
        tree?.update(<Harness initialProgressSuppressed />);
        tracker?.onSentenceView(5);
        vi.advanceTimersByTime(1500);
        await flushPromises();
      });

      expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
        {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: { kind: "sentence", index: 5 },
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      act(() => {
        tree?.unmount();
      });
      vi.useRealTimers();
    }
  });
});
