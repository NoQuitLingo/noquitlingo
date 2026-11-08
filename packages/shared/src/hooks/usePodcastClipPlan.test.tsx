import React from "react";
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  confirmPlan: vi.fn(),
  createPlan: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  podcastReviewApi: apiMocks,
}));

import {
  usePodcastClipPlan,
  type UsePodcastClipPlanOptions,
  type UsePodcastClipPlanResult,
} from "./usePodcastClipPlan";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function plan(coverage: number, revision: number, episodeId = 7) {
  return {
    id: 11,
    episode_id: episodeId,
    session_key: `podcast-episode:${episodeId}`,
    batch_number: 1,
    revision,
    status: "draft" as const,
    coverage,
    coverage_label: "Balanced",
    candidate_count: 1,
    selected_count: 1,
    manual_count: 0,
    estimated_minutes: 1,
    algorithm_version: "test-v1",
    candidates: [
      {
        candidate_key: "candidate:1",
        start_seconds: 10,
        end_seconds: 18,
        transcript: "A useful sentence.",
        previous_context: null,
        next_context: null,
        reasons: ["lookup"],
        score: 6,
        is_manual: false,
      },
    ],
    created_at: "2026-08-29T00:00:00Z",
    confirmed_at: null,
  };
}

function Harness({
  episodeId = 7,
  audioDurationSeconds,
  onConfirmed,
  onValue,
}: {
  episodeId?: number;
  audioDurationSeconds?: number;
  onConfirmed?: UsePodcastClipPlanOptions["onConfirmed"];
  onValue: (value: UsePodcastClipPlanResult) => void;
}) {
  onValue(
    usePodcastClipPlan({
      episodeId,
      audioDurationSeconds,
      initialCoverage: 1,
      onConfirmed,
    }),
  );
  return null;
}

function RecoveryHarness({
  onConfirmed,
}: {
  onConfirmed: NonNullable<UsePodcastClipPlanOptions["onConfirmed"]>;
}) {
  usePodcastClipPlan({
    episodeId: 7,
    onConfirmed,
  });
  return null;
}

describe("usePodcastClipPlan", () => {
  beforeEach(() => {
    apiMocks.confirmPlan.mockReset();
    apiMocks.createPlan.mockReset();
  });

  it("keeps the user's coverage when evidence refreshes the same Plan", async () => {
    apiMocks.createPlan
      .mockResolvedValueOnce(plan(1, 1))
      .mockResolvedValueOnce(plan(3, 2));
    let controller!: UsePodcastClipPlanResult;

    await act(async () => {
      create(<Harness onValue={(value) => (controller = value)} />);
    });
    act(() => controller.actions.setCoverage(3));
    await act(async () => {
      await controller.actions.load();
    });

    expect(apiMocks.createPlan).toHaveBeenNthCalledWith(2, 7, {
      session_key: "podcast-episode:7",
      coverage: 3,
      observations: [],
    });
    expect(controller.data.coverage).toBe(3);
  });

  it("resets coverage when the Episode identity changes", async () => {
    apiMocks.createPlan
      .mockResolvedValueOnce(plan(1, 1))
      .mockResolvedValueOnce(plan(1, 1, 8));
    let controller!: UsePodcastClipPlanResult;
    let renderer!: ReturnType<typeof create>;

    await act(async () => {
      renderer = create(
        <Harness episodeId={7} onValue={(value) => (controller = value)} />,
      );
    });
    act(() => controller.actions.setCoverage(3));
    await act(async () => {
      renderer.update(
        <Harness episodeId={8} onValue={(value) => (controller = value)} />,
      );
    });

    expect(apiMocks.createPlan).toHaveBeenNthCalledWith(2, 8, {
      session_key: "podcast-episode:8",
      coverage: 1,
      observations: [],
    });
    expect(controller.data.coverage).toBe(1);
  });

  it("keeps a confirmed Plan saved when local materialization fails", async () => {
    const confirmedPlan = {
      ...plan(1, 2),
      status: "confirmed" as const,
      confirmed_at: "2026-08-29T00:01:00Z",
    };
    const result = { plan: confirmedPlan, clips: [] };
    const materializationError = new Error("local source moved");
    const onConfirmed = vi.fn().mockRejectedValue(materializationError);
    apiMocks.createPlan.mockResolvedValue(plan(1, 1));
    apiMocks.confirmPlan.mockResolvedValue(result);
    let controller!: UsePodcastClipPlanResult;

    await act(async () => {
      create(
        <Harness
          onConfirmed={onConfirmed}
          onValue={(value) => (controller = value)}
        />,
      );
    });
    await act(async () => {
      await controller.actions.save();
    });

    expect(controller.data.saveState).toBe("saved");
    expect(controller.data.plan).toEqual(confirmedPlan);
    expect(controller.data.error).toBe(materializationError);
    expect(onConfirmed).toHaveBeenCalledWith(result);
  });

  it("resumes local materialization once for a confirmed Plan after a StrictMode reload", async () => {
    const confirmedPlan = {
      ...plan(1, 3),
      status: "confirmed" as const,
      confirmed_at: "2026-08-29T00:01:00Z",
    };
    const result = {
      plan: confirmedPlan,
      clips: [
        {
          id: 41,
          episode_id: 7,
          candidate_key: "candidate:1",
          title: "A useful show",
          source_title: "Source",
          start_seconds: 10,
          end_seconds: 18,
          duration_seconds: 8,
          transcript: "A useful sentence.",
          previous_context: null,
          next_context: null,
          reasons: ["lookup"],
          is_manual: false,
          status: "awaiting_upload" as const,
          upload_error: null,
          asset_id: null,
          asset_sha256: null,
          source_sha256: null,
          asset_url: null,
        },
      ],
    };
    const onConfirmed = vi.fn();
    apiMocks.createPlan.mockResolvedValue(confirmedPlan);
    apiMocks.confirmPlan.mockResolvedValue(result);

    await act(async () => {
      create(
        <React.StrictMode>
          <RecoveryHarness onConfirmed={onConfirmed} />
        </React.StrictMode>,
      );
    });

    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(apiMocks.confirmPlan).toHaveBeenCalledTimes(1);
    expect(apiMocks.confirmPlan).toHaveBeenCalledWith(11, {
      coverage: 1,
      planRevision: 3,
      idempotencyKey: "podcast-clip:podcast-episode:7:1",
      selectedCandidateKeys: ["candidate:1"],
    });
    expect(onConfirmed).toHaveBeenCalledWith(result);
  });

  it("does not reannounce ready Clips after reload or audio metadata discovery", async () => {
    const confirmedPlan = {
      ...plan(1, 3),
      status: "confirmed" as const,
      confirmed_at: "2026-08-29T00:01:00Z",
    };
    const onConfirmed = vi.fn();
    apiMocks.createPlan.mockResolvedValue(confirmedPlan);
    apiMocks.confirmPlan.mockResolvedValue({
      plan: confirmedPlan,
      clips: Array.from({ length: 37 }, (_, index) => ({
        id: index + 1,
        status: "ready_new",
      })),
    });
    let renderer!: ReturnType<typeof create>;
    let controller!: UsePodcastClipPlanResult;
    const onValue = (value: UsePodcastClipPlanResult) => (controller = value);

    await act(async () => {
      renderer = create(
        <Harness
          audioDurationSeconds={0}
          onConfirmed={onConfirmed}
          onValue={onValue}
        />,
      );
    });
    await act(async () => {
      renderer.update(
        <Harness
          audioDurationSeconds={1800}
          onConfirmed={onConfirmed}
          onValue={onValue}
        />,
      );
    });

    expect(onConfirmed).not.toHaveBeenCalled();
    expect(controller.data.saveState).toBe("saved");
    expect(controller.data.loading).toBe(false);
  });
});
