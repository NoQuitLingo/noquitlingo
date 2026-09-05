import React from "react";
import {
  act,
  cleanup,
  render,
  waitFor,
} from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ContentOcrJobResponse,
  ComicOcrJobEvent,
} from "../visual-reading/comicApi";
import { useComicOcrItemJobs } from "./useComicOcrItemJobs";

const ocrApiMocks = vi.hoisted(() => {
  const listeners = new Set<(event: ComicOcrJobEvent) => void>();
  return {
    listeners,
    subscribeComicOcrItemJobs: vi.fn(
      (listener: (event: ComicOcrJobEvent) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    ),
    getComicOcrItemJob: vi.fn(),
    startComicOcrItemJob: vi.fn(),
  };
});

vi.mock("../visual-reading/comicApi", () => ({
  getComicOcrItemJob: ocrApiMocks.getComicOcrItemJob,
  startComicOcrItemJob: ocrApiMocks.startComicOcrItemJob,
  subscribeComicOcrItemJobs: ocrApiMocks.subscribeComicOcrItemJobs,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const createJob = (
  status: ContentOcrJobResponse["status"],
  overrides: Partial<ContentOcrJobResponse> = {},
): ContentOcrJobResponse => ({
  job_id: 1,
  source_id: "comic:book-one:0",
  source_type: "comic",
  scope: "item",
  trigger: "manual_item_batch",
  status,
  total_targets: 4,
  processed_targets: status === "completed" ? 4 : 1,
  ready_targets: status === "completed" ? 4 : 0,
  no_text_targets: 0,
  failed_targets: 0,
  progress_percent: status === "completed" ? 100 : 25,
  created_at: "2026-07-28T00:00:00Z",
  updated_at: "2026-07-28T00:00:00Z",
  ...overrides,
});

type HookValue = ReturnType<typeof useComicOcrItemJobs>;

const renderHookHarness = (sourceIds: readonly string[]) => {
  let current: HookValue | null = null;

  function Harness() {
    current = useComicOcrItemJobs({ sourceIds });
    return React.createElement("HookHarness");
  }

  const rendered = render(<Harness />);
  return {
    ...rendered,
    get current() {
      if (!current) throw new Error("OCR hook has not rendered");
      return current;
    },
  };
};

describe("useComicOcrItemJobs", () => {
  beforeEach(() => {
    vi.useRealTimers();
    ocrApiMocks.getComicOcrItemJob.mockReset();
    ocrApiMocks.startComicOcrItemJob.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("loads each source once while an item-job request is in flight", async () => {
    let resolveRequest!: (value: { job: ContentOcrJobResponse }) => void;
    ocrApiMocks.getComicOcrItemJob.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );

    const hook = renderHookHarness(["comic:book-one:0", "comic:book-one:0"]);

    await waitFor(() => {
      expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await hook.current.actions.refreshJob("comic:book-one:0");
    });
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(1);

    const queuedJob = createJob("queued");
    await act(async () => {
      resolveRequest({ job: queuedJob });
      await Promise.resolve();
    });

    expect(hook.current.data.jobsBySourceId["comic:book-one:0"]).toEqual(
      queuedJob,
    );
  });

  it("subscribes to the shared job owner without adding a second poll interval", async () => {
    vi.useFakeTimers();
    const queuedJob = createJob("processing");
    const completedJob = createJob("completed");
    ocrApiMocks.getComicOcrItemJob.mockResolvedValue({ job: queuedJob });

    const hook = renderHookHarness(["comic:book-one:0"]);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.current.data.jobsBySourceId["comic:book-one:0"]).toEqual(
      queuedJob,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(1);
    act(() => {
      for (const listener of ocrApiMocks.listeners)
        listener({
          kind: "job",
          sourceId: completedJob.source_id,
          job: completedJob,
        });
    });
    expect(hook.current.data.jobsBySourceId["comic:book-one:0"]).toEqual(
      completedJob,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(1);
  });

  it("bounds initial fan-out and stops queued work after unmount", async () => {
    const pending: Array<{
      resolve: (value: { job: null }) => void;
      reject: (error: Error) => void;
      signal: AbortSignal;
    }> = [];
    ocrApiMocks.getComicOcrItemJob.mockImplementation(
      (_source, options) =>
        new Promise((resolve, reject) =>
          pending.push({ resolve, reject, signal: options.signal }),
        ),
    );
    const hook = renderHookHarness(
      Array.from({ length: 200 }, (_, index) => `comic:book-${index}:0`),
    );
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(4);
    await act(async () => {
      pending[0].resolve({ job: null });
      pending[1].reject(new Error("offline"));
    });
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(6);
    expect(hook.current.data.jobsBySourceId).toEqual({});
    hook.unmount();
    expect(pending.every((request) => request.signal.aborted)).toBe(true);
    await act(async () => {
      for (const request of pending) request.resolve({ job: null });
    });
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(6);
    expect(ocrApiMocks.listeners.size).toBe(0);
  });

  it("reloads after runtime reset and ignores a cancelled previous-generation response", async () => {
    const pending: Array<(value: { job: ContentOcrJobResponse }) => void> = [];
    ocrApiMocks.getComicOcrItemJob.mockImplementation(
      () => new Promise((resolve) => pending.push(resolve)),
    );
    const hook = renderHookHarness(["comic:book-one:0"]);
    expect(pending).toHaveLength(1);
    act(() => {
      for (const listener of ocrApiMocks.listeners) listener({ kind: "reset" });
    });
    expect(pending).toHaveLength(2);
    await act(async () => {
      pending[0]({ job: createJob("processing") });
    });
    expect(hook.current.data.jobsBySourceId).toEqual({});
    await act(async () => {
      pending[1]({ job: createJob("completed") });
    });
    expect(hook.current.data.jobsBySourceId["comic:book-one:0"]?.status).toBe(
      "completed",
    );
  });

  it("owns start loading state and coalesces duplicate start commands", async () => {
    let resolveStart!: (value: ContentOcrJobResponse) => void;
    ocrApiMocks.startComicOcrItemJob.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );
    const hook = renderHookHarness([]);

    let firstStart!: Promise<ContentOcrJobResponse | null>;
    await act(async () => {
      firstStart = hook.current.actions.startJob("comic:book-one:0");
      await Promise.resolve();
    });
    expect(hook.current.data.startingSourceIds["comic:book-one:0"]).toBe(true);

    await act(async () => {
      await expect(
        hook.current.actions.startJob("comic:book-one:0"),
      ).resolves.toBeNull();
    });
    expect(ocrApiMocks.startComicOcrItemJob).toHaveBeenCalledTimes(1);

    const completedJob = createJob("completed");
    await act(async () => {
      resolveStart(completedJob);
      await firstStart;
    });

    expect(hook.current.data.startingSourceIds["comic:book-one:0"]).toBe(false);
    expect(hook.current.data.jobsBySourceId["comic:book-one:0"]).toEqual(
      completedJob,
    );
  });
});
