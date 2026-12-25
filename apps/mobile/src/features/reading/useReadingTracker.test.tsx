import React from "react";
import {
  act,
  cleanup,
  render,
  waitFor,
} from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { contentProgressApi } = vi.hoisted(() => ({
  contentProgressApi: {
    putProgress: vi.fn(),
    postActivity: vi.fn(),
  },
}));

vi.mock("@noquitlingo/api", async () => ({
  contentProgressApi,
  ...(await import("../../../../../packages/api/src/requestDeadline")),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

import { useReadingTracker } from "../../../../../packages/shared/src/hooks/useReadingTracker";
import { setPlatformAdapter } from "../../../../../packages/shared/src/platform/adapter";
import { createCacheScope } from "../../../../../packages/shared/src/clientCache/identity";
import { createReadingProgressBinding } from "../../../../../packages/shared/src/utils/readingProgressBinding";
import { readReadingProgressOutbox } from "../../../../../packages/shared/src/utils/readingProgressOutbox";
const binding = createReadingProgressBinding(
  createCacheScope("https://api.test", "account-1"),
  () => true,
);
import { subscribeContentProgressChanged } from "../../../../../packages/shared/src/utils/contentProgressEvents";

const flushPromises = async () => {
  for (let index = 0; index < 30; index += 1) {
    await Promise.resolve();
  }
};

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function renderHookHarness(Harness: React.ComponentType) {
  const result = render(React.createElement(Harness));
  return result;
}

describe("useReadingTracker", () => {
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
  let visibilityCallback: ((isVisible: boolean) => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    storageData.clear();
    storageAdapter.getItem.mockClear();
    storageAdapter.setItem.mockClear();
    storageAdapter.removeItem.mockClear();
    visibilityCallback = null;
    setPlatformAdapter({
      visibility: {
        onVisibilityChange: (callback) => {
          visibilityCallback = callback;
          return () => {
            visibilityCallback = null;
          };
        },
      },
      storage: storageAdapter,
    });
    contentProgressApi.putProgress.mockReset();
    contentProgressApi.postActivity.mockReset();
    contentProgressApi.putProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 7 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    contentProgressApi.postActivity.mockResolvedValue({ status: "ok" });
  });

  it("does not start ordinary Reading progress or activity for a Review-owned route", async () => {
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Article Review",
        sentences: ["A.", "B."],
        sourceType: "epub",
        enabled: false,
      });

      return React.createElement("TestHarness");
    }

    const view = renderHookHarness(Harness);
    await act(async () => {
      vi.advanceTimersByTime(65_000);
      trackerApi.onSentenceView(1, { immediate: true });
      trackerApi.onWordClick();
      trackerApi.onInteraction();
      visibilityCallback?.(false);
      await flushPromises();
      view.unmount();
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
    expect(contentProgressApi.postActivity).not.toHaveBeenCalled();
  });

  it("saves sentence anchors through content progress instead of reading sessions", async () => {
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D.", "E.", "F.", "G.", "H."],
      });

      return React.createElement("TestHarness");
    }

    const view = renderHookHarness(Harness);
    await flushPromises();

    act(() => {
      trackerApi.onSentenceView(7);
    });

    await act(async () => {
      vi.advanceTimersByTime(999);
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
      await flushPromises();
    });

    await act(async () => {
      view.unmount();
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 7 },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("flushes an immediate sentence anchor without advancing the debounce timer", async () => {
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D."],
      });

      return React.createElement("TestHarness");
    }

    const view = renderHookHarness(Harness);
    await act(async () => {
      await flushPromises();
    });

    act(() => {
      trackerApi.onSentenceView(3, { immediate: true });
    });
    await act(async () => {
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);
    expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 3 },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await act(async () => {
      view.unmount();
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);
  });

  it("submits immediate progress writes in anchor report order", async () => {
    const firstPut = createDeferred<{
      source_type: string;
      source_id: string;
      anchor: { kind: "sentence"; index: number };
      updated_at: string;
    }>();
    contentProgressApi.putProgress.mockImplementationOnce(
      () => firstPut.promise,
    );
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D.", "E.", "F.", "G.", "H."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await act(async () => {
      await flushPromises();
    });

    act(() => {
      trackerApi.onSentenceView(7, { immediate: true });
    });
    await act(async () => {
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);

    act(() => {
      trackerApi.onSentenceView(2);
    });
    await act(async () => {
      vi.advanceTimersByTime(999);
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(1);
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstPut.resolve({
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 7 },
        updated_at: "2026-01-01T00:00:00Z",
      });
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(2);
    expect(contentProgressApi.putProgress).toHaveBeenNthCalledWith(
      1,
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 7 },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(contentProgressApi.putProgress).toHaveBeenNthCalledWith(
      2,
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 2 },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("does not send a failed durable write and continues with the next intent", async () => {
    storageAdapter.setItem.mockRejectedValueOnce(
      new Error("storage unavailable"),
    );
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await act(async () => {
      await flushPromises();
    });

    act(() => {
      trackerApi.onSentenceView(3, { immediate: true });
    });
    await act(async () => {
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
    act(() => {
      trackerApi.onSentenceView(1);
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);

    expect(contentProgressApi.putProgress).toHaveBeenLastCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 1 },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("notifies listeners after saving epub progress so home can refresh", async () => {
    const events: unknown[] = [];
    const unsubscribe = subscribeContentProgressChanged((event) => {
      events.push(event);
    });
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D."],
      });

      return React.createElement("TestHarness");
    }

    try {
      renderHookHarness(Harness);
      await flushPromises();

      act(() => {
        trackerApi.onSentenceView(3);
      });

      await act(async () => {
        vi.advanceTimersByTime(1000);
        await flushPromises();
      });

      expect(events).toContainEqual({
        sourceType: "epub",
        sourceId: "epub:book:1",
        status: "progress",
        origin: "mobile",
      });
    } finally {
      unsubscribe();
    }
  });

  it("flushes page progress and reading activity when the app backgrounds", async () => {
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await act(async () => {
      await flushPromises();
    });

    act(() => {
      vi.advanceTimersByTime(2500);
      trackerApi.onPageView(2);
      visibilityCallback?.(false);
    });

    await act(async () => {
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "page", index: 2 },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:book:1",
        mode: "reading",
        local_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        active_seconds_delta: 2,
        event_id: expect.any(String),
        anchor: { kind: "page", index: 2 },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);
  });

  it("does not post the same activity twice when blur and unmount flush concurrently", async () => {
    const activityPost = createDeferred<{ status: string }>();
    contentProgressApi.postActivity.mockImplementationOnce(
      () => activityPost.promise,
    );
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await act(async () => {
      await flushPromises();
    });

    let firstFlush!: Promise<void>;
    let secondFlush!: Promise<void>;
    act(() => {
      vi.advanceTimersByTime(2500);
      firstFlush = trackerApi.flushActivity();
      secondFlush = trackerApi.flushActivity();
    });
    await act(async () => {
      await flushPromises();
    });

    expect(contentProgressApi.postActivity).toHaveBeenCalledTimes(1);
    expect(contentProgressApi.postActivity).toHaveBeenCalledWith(
      expect.objectContaining({ active_seconds_delta: 2 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await act(async () => {
      activityPost.resolve({ status: "ok" });
      await Promise.all([firstFlush, secondFlush]);
    });
  });

  it("bounds pre-idle activity and does not backfill it again when interaction resumes", async () => {
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      vi.advanceTimersByTime(31_000);
      trackerApi.onInteraction();
      await trackerApi.flushActivity();
      await flushPromises();
    });

    // The actual owner records the first active window at its idle deadline.
    // The subsequent interaction must not re-add that window or the idle gap.
    expect(contentProgressApi.postActivity).toHaveBeenCalledTimes(1);
    expect(contentProgressApi.postActivity.mock.calls[0][0]).toMatchObject({
      active_seconds_delta: 30,
      event_id: expect.any(String),
    });
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await trackerApi.flushActivity();
      await flushPromises();
    });
    expect(contentProgressApi.postActivity).toHaveBeenCalledTimes(2);
    expect(contentProgressApi.postActivity.mock.calls[1][0]).toMatchObject({
      active_seconds_delta: 1,
      event_id: expect.any(String),
    });
    expect(contentProgressApi.postActivity.mock.calls[1][0].event_id).not.toBe(
      contentProgressApi.postActivity.mock.calls[0][0].event_id,
    );
  });

  it("stores failed progress saves in an account and backend scoped pending key", async () => {
    contentProgressApi.putProgress.mockRejectedValueOnce(new Error("offline"));
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await flushPromises();

    act(() => {
      trackerApi.onSentenceView(3);
      vi.advanceTimersByTime(1000);
    });

    await act(async () => {
      await flushPromises();
    });

    const pendingCall = storageAdapter.setItem.mock.calls.find(([key]) =>
      key.startsWith("noquitlingo:content-progress-pending:v1"),
    );
    expect(pendingCall?.[0]).toContain("account-1");
    expect(pendingCall?.[0]).toContain("https%3A%2F%2Fapi.test");
    expect(pendingCall?.[0]).toContain("epub%3Abook%3A1");
    expect(JSON.parse(pendingCall?.[1] || "{}")).toMatchObject({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 3 },
      attempt_count: 0,
      write_id: expect.any(String),
    });
  });

  it("stores a failed write under its captured source after switching sections", async () => {
    const firstPut = createDeferred<never>();
    contentProgressApi.putProgress.mockImplementationOnce(
      () => firstPut.promise,
    );
    const events: unknown[] = [];
    const unsubscribe = subscribeContentProgressChanged((event) => {
      events.push(event);
    });
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A."],
      });

      return React.createElement("TestHarness");
    }

    try {
      renderHookHarness(Harness);
      await act(async () => {
        await flushPromises();
      });

      act(() => {
        trackerApi.onPageView(2, { immediate: true });
        trackerApi.setContentSource("epub:book:2", "epub");
      });
      await act(async () => {
        await flushPromises();
      });
      expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);

      await act(async () => {
        firstPut.reject(new Error("offline"));
        await flushPromises();
      });

      const pendingCall = storageAdapter.setItem.mock.calls.find(([key]) =>
        key.startsWith("noquitlingo:content-progress-pending:v1"),
      );
      expect(pendingCall?.[0]).toContain("epub%3Abook%3A1");
      expect(pendingCall?.[0]).not.toContain("epub%3Abook%3A2");
      expect(JSON.parse(pendingCall?.[1] || "{}")).toMatchObject({
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "page", index: 2 },
        attempt_count: 0,
        write_id: expect.any(String),
      });
      expect(events).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it("retries scoped pending progress when tracking starts", async () => {
    const pendingKey =
      "noquitlingo:content-progress-pending:v1:account-1:https%3A%2F%2Fapi.test:epub:epub%3Abook%3A1";
    storageData.set(
      pendingKey,
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 2 },
        saved_at: "2026-01-01T00:00:00.000Z",
        attempt_count: 1,
      }),
    );

    function Harness() {
      useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await flushPromises();

    await waitFor(() => {
      expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
        {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: { kind: "sentence", index: 2 },
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    expect(storageAdapter.removeItem).toHaveBeenCalledWith(pendingKey);
  });

  it("retains the original pending receipt when an ordinary response changes canonical identity", async () => {
    const aliasKey =
      "noquitlingo:content-progress-pending:v1:account-1:https%3A%2F%2Fapi.test:epub:epub%3Aalias%3A1";
    contentProgressApi.putProgress.mockResolvedValueOnce({
      source_type: "epub",
      source_id: "epub:stable:1",
      anchor: { kind: "sentence", index: 3 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:alias:1",
        articleTitle: "Tracked Reading",
        sentences: ["A.", "B.", "C.", "D."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await flushPromises();

    act(() => {
      trackerApi.onSentenceView(3);
      vi.advanceTimersByTime(1000);
    });

    await act(async () => {
      await flushPromises();
    });

    expect(storageAdapter.removeItem).not.toHaveBeenCalledWith(aliasKey);
    expect(JSON.parse(storageData.get(aliasKey)!).anchor.index).toBe(3);
  });

  it("does not let stale progress responses switch back after content source changes", async () => {
    let resolveFirstPut: (value: unknown) => void = () => {};
    const firstPut = new Promise((resolve) => {
      resolveFirstPut = resolve;
    });
    contentProgressApi.putProgress
      .mockReturnValueOnce(firstPut)
      .mockResolvedValue({});
    let trackerApi!: ReturnType<typeof useReadingTracker>;

    function Harness() {
      trackerApi = useReadingTracker({
        binding,
        articleId: "epub:book:1",
        articleTitle: "Tracked Reading",
        sentences: ["A."],
      });

      return React.createElement("TestHarness");
    }

    renderHookHarness(Harness);
    await flushPromises();

    act(() => {
      trackerApi.onPageView(2);
      trackerApi.setContentSource("epub:book:2", "epub");
    });
    await act(async () => {
      await flushPromises();
    });
    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);

    act(() => {
      trackerApi.onPageView(0);
    });
    resolveFirstPut({
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "page", index: 2 },
      updated_at: "2026-01-01T00:00:00Z",
    });
    await act(async () => {
      await flushPromises();
    });

    act(() => {
      trackerApi.setContentSource("epub:book:2", "epub");
    });
    await act(async () => {
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);
  });

  it("exposes scoped pending progress for mobile same-device restore", async () => {
    const pendingKey =
      "noquitlingo:content-progress-pending:v1:account-1:https%3A%2F%2Fapi.test:epub:epub%3Abook%3A1";
    storageData.set(
      pendingKey,
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:book:1",
        anchor: { kind: "page", index: 4 },
        saved_at: "2026-01-01T00:00:00.000Z",
        attempt_count: 1,
      }),
    );

    await expect(
      readReadingProgressOutbox(storageAdapter, binding, "epub", "epub:book:1"),
    ).resolves.toMatchObject({
      request: { anchor: { kind: "page", index: 4 } },
    });
  });
});
