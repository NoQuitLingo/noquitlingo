import React from "react";
import { act, render, waitFor } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ContentOcrJobResponse } from "../visual-reading/comicApi";
import { useComicOcrItemJobs } from "./useComicOcrItemJobs";

const ocrApiMocks = vi.hoisted(() => ({
  getComicOcrItemJob: vi.fn(),
  startComicOcrItemJob: vi.fn(),
}));

vi.mock("../visual-reading/comicApi", () => ({
  getComicOcrItemJob: ocrApiMocks.getComicOcrItemJob,
  startComicOcrItemJob: ocrApiMocks.startComicOcrItemJob,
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

  it("polls active jobs and stops after the refreshed job completes", async () => {
    vi.useFakeTimers();
    const queuedJob = createJob("processing");
    const completedJob = createJob("completed");
    ocrApiMocks.getComicOcrItemJob
      .mockResolvedValueOnce({ job: queuedJob })
      .mockResolvedValueOnce({ job: completedJob });

    const hook = renderHookHarness(["comic:book-one:0"]);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.current.data.jobsBySourceId["comic:book-one:0"]).toEqual(
      queuedJob,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(2);
    expect(hook.current.data.jobsBySourceId["comic:book-one:0"]).toEqual(
      completedJob,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(ocrApiMocks.getComicOcrItemJob).toHaveBeenCalledTimes(2);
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
