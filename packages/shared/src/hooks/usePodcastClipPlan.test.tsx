import type { PodcastClipPlanConfirmResponse } from "@noquitlingo/api";
import React from "react";
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  confirmPlan: vi.fn(),
  createPlan: vi.fn(),
}));

vi.mock("@noquitlingo/api", () => ({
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
    learning_language: "en" as const,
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

function pendingClip() {
  return {
    id: 41,
    episode_id: 7,
    learning_language: "en" as const,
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
  };
}

function Harness({
  episodeId = 7,
  initialCoverage = 1,
  audioDurationSeconds,
  onConfirmed,
  onValue,
}: {
  episodeId?: number;
  initialCoverage?: UsePodcastClipPlanOptions["initialCoverage"];
  audioDurationSeconds?: number;
  onConfirmed?: UsePodcastClipPlanOptions["onConfirmed"];
  onValue: (value: UsePodcastClipPlanResult) => void;
}) {
  onValue(
    usePodcastClipPlan({
      episodeId,
      audioDurationSeconds,
      initialCoverage,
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
      learning_language: "en",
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
      learning_language: "en",
      session_key: "podcast-episode:8",
      coverage: 1,
      observations: [],
    });
    expect(controller.data.coverage).toBe(1);
  });

  it("refreshes the next draft without immediately retrying failed audio preparation", async () => {
    const confirmedPlan = {
      ...plan(1, 2),
      status: "confirmed" as const,
      confirmed_at: "2026-08-29T00:01:00Z",
    };
    const result = { plan: confirmedPlan, clips: [pendingClip()] };
    const materializationError = new Error("local source moved");
    const onConfirmed = vi.fn().mockRejectedValue(materializationError);
    const nextDraft = {
      ...plan(1, 1),
      id: 12,
      batch_number: 2,
      candidates: [],
      candidate_count: 0,
      selected_count: 0,
    };
    apiMocks.createPlan
      .mockResolvedValueOnce(plan(1, 1))
      .mockResolvedValue(nextDraft);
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

    expect(controller.data.saveState).toBe("idle");
    expect(controller.data.plan).toEqual(nextDraft);
    expect(controller.data.snapshot?.clipCount).toBe(0);
    expect(controller.data.error).toBe(materializationError);
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith(result);
    await act(async () => {
      await controller.actions.save();
    });
    expect(apiMocks.confirmPlan).toHaveBeenCalledTimes(1);
  });

  it("continues higher coverage after saving and makes repeated coverage a no-op", async () => {
    const candidates = Array.from({ length: 4 }, (_, index) => ({
      ...plan(0, 1).candidates[0],
      candidate_key: `candidate:${index + 1}`,
      minimum_coverage: index,
    }));
    const first = { ...plan(0, 1), candidate_count: 4, candidates };
    const second = {
      ...plan(0, 1),
      id: 12,
      batch_number: 2,
      candidate_count: 3,
      selected_count: 0,
      candidates: candidates.slice(1),
    };
    const third = {
      ...plan(1, 1),
      id: 13,
      batch_number: 3,
      candidate_count: 2,
      selected_count: 0,
      candidates: candidates.slice(2),
    };
    apiMocks.createPlan
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValue(third);
    apiMocks.confirmPlan
      .mockResolvedValueOnce({
        plan: { ...first, status: "confirmed" },
        clips: [pendingClip()],
      })
      .mockResolvedValueOnce({
        plan: { ...second, coverage: 1, status: "confirmed" },
        clips: [{ ...pendingClip(), id: 42, candidate_key: "candidate:2" }],
      });
    const onConfirmed = vi.fn();
    let controller!: UsePodcastClipPlanResult;
    await act(async () => {
      create(
        <Harness
          initialCoverage={0}
          onConfirmed={onConfirmed}
          onValue={(value) => (controller = value)}
        />,
      );
    });
    expect(controller.data.snapshot?.clipCount).toBe(1);
    await act(async () => {
      await controller.actions.save();
    });
    expect(controller.data.plan?.id).toBe(12);
    expect(controller.data.saveState).toBe("idle");
    expect(controller.data.snapshot?.clipCount).toBe(0);
    await act(async () => {
      await controller.actions.save();
    });
    expect(apiMocks.confirmPlan).toHaveBeenCalledTimes(1);
    act(() => controller.actions.setCoverage(1));
    expect(controller.data.snapshot?.clipCount).toBe(1);
    await act(async () => {
      await controller.actions.save();
    });
    expect(apiMocks.confirmPlan).toHaveBeenNthCalledWith(
      1,
      11,
      expect.objectContaining({
        coverage: 0,
        selectedCandidateKeys: ["candidate:1"],
      }),
    );
    expect(apiMocks.confirmPlan).toHaveBeenNthCalledWith(
      2,
      12,
      expect.objectContaining({
        coverage: 1,
        idempotencyKey: "podcast-clip:podcast-episode:7:2",
        selectedCandidateKeys: ["candidate:2"],
      }),
    );
    expect(controller.data.snapshot?.clipCount).toBe(0);
    expect(onConfirmed).toHaveBeenCalledTimes(2);
  });

  it("recovers unfinished audio from earlier batches alongside an empty draft", async () => {
    const draft = {
      ...plan(1, 1),
      candidates: [],
      candidate_count: 0,
      selected_count: 0,
      pending_clips: [pendingClip()],
    };
    apiMocks.createPlan.mockResolvedValue(draft);
    const onConfirmed = vi.fn();
    let controller!: UsePodcastClipPlanResult;
    await act(async () => {
      create(
        <Harness
          onConfirmed={onConfirmed}
          onValue={(value) => (controller = value)}
        />,
      );
    });
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith({
      plan: draft,
      clips: draft.pending_clips,
    });
    expect(apiMocks.confirmPlan).not.toHaveBeenCalled();
    expect(controller.data.saveState).toBe("idle");
    expect(controller.data.snapshot?.clipCount).toBe(0);
  });

  it("keeps durable confirmation if the next draft cannot load", async () => {
    const confirmed = { ...plan(1, 1), status: "confirmed" as const };
    const refreshError = new Error("offline after confirmation");
    apiMocks.createPlan
      .mockResolvedValueOnce(plan(1, 1))
      .mockRejectedValue(refreshError);
    apiMocks.confirmPlan.mockResolvedValue({ plan: confirmed, clips: [] });
    let controller!: UsePodcastClipPlanResult;
    await act(async () => {
      create(<Harness onValue={(value) => (controller = value)} />);
    });
    await act(async () => {
      await controller.actions.save();
    });
    expect(controller.data.plan).toEqual(confirmed);
    expect(controller.data.saveState).toBe("saved");
    expect(controller.data.error).toBe(refreshError);
    await act(async () => {
      await controller.actions.save();
    });
    expect(apiMocks.confirmPlan).toHaveBeenCalledTimes(1);
  });

  it("refreshes a conflicting stale selection without automatically saving again", async () => {
    const conflict = Object.assign(new Error("refresh the plan"), {
      status: 409,
    });
    const refreshed = {
      ...plan(1, 2),
      candidates: [],
      candidate_count: 0,
      selected_count: 0,
    };
    apiMocks.createPlan
      .mockResolvedValueOnce(plan(1, 1))
      .mockResolvedValue(refreshed);
    apiMocks.confirmPlan.mockRejectedValue(conflict);
    let controller!: UsePodcastClipPlanResult;
    await act(async () => {
      create(<Harness onValue={(value) => (controller = value)} />);
    });
    await act(async () => {
      await controller.actions.save();
    });
    expect(controller.data.plan).toEqual(refreshed);
    expect(controller.data.snapshot?.clipCount).toBe(0);
    expect(controller.data.error).toBe(conflict);
    expect(apiMocks.confirmPlan).toHaveBeenCalledTimes(1);
  });

  it("finishes confirmation when audio metadata arrives during saving", async () => {
    let finish!: (value: PodcastClipPlanConfirmResponse) => void;
    const nextDraft = {
      ...plan(1, 1),
      id: 12,
      batch_number: 2,
      candidates: [],
      candidate_count: 0,
      selected_count: 0,
    };
    apiMocks.createPlan
      .mockResolvedValueOnce(plan(1, 1))
      .mockResolvedValue(nextDraft);
    apiMocks.confirmPlan.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onConfirmed = vi.fn();
    let controller!: UsePodcastClipPlanResult;
    let renderer!: ReturnType<typeof create>;
    let saving!: Promise<unknown>;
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
    act(() => {
      saving = controller.actions.save();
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
    expect(controller.data.saveState).toBe("saving");
    expect(apiMocks.createPlan).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish({
        plan: { ...plan(1, 1), status: "confirmed" },
        clips: [pendingClip()],
      });
      await saving;
    });
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(controller.data.plan).toEqual(nextDraft);
    expect(controller.data.saveState).toBe("idle");
    expect(controller.data.loading).toBe(false);
    expect(apiMocks.createPlan).toHaveBeenLastCalledWith(
      7,
      expect.objectContaining({ audio_duration_seconds: 1800 }),
    );
  });

  it("shares pending audio recovery across metadata changes and overlapping loads", async () => {
    const draft = { ...plan(1, 1), pending_clips: [pendingClip()] };
    apiMocks.createPlan.mockResolvedValue(draft);
    let finish!: () => void;
    const onConfirmed = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    let controller!: UsePodcastClipPlanResult;
    let renderer!: ReturnType<typeof create>;
    let reloading!: Promise<unknown>;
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
    act(() => {
      reloading = controller.actions.load();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(apiMocks.createPlan).toHaveBeenCalledTimes(3);
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith({
      plan: draft,
      clips: draft.pending_clips,
    });
    await act(async () => {
      finish();
      await reloading;
    });
    expect(controller.data.plan).toEqual(draft);
    expect(controller.data.loading).toBe(false);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it("does not prepare old Episode audio after switching Episodes during confirmation", async () => {
    let finish!: (value: PodcastClipPlanConfirmResponse) => void;
    apiMocks.createPlan
      .mockResolvedValueOnce(plan(1, 1))
      .mockResolvedValueOnce(plan(1, 1, 8));
    apiMocks.confirmPlan.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onConfirmed = vi.fn();
    let controller!: UsePodcastClipPlanResult;
    let renderer!: ReturnType<typeof create>;
    let saving!: Promise<unknown>;
    await act(async () => {
      renderer = create(
        <Harness
          onConfirmed={onConfirmed}
          onValue={(value) => (controller = value)}
        />,
      );
    });
    act(() => {
      saving = controller.actions.save();
    });
    await act(async () => {
      await controller.actions.load();
    });
    expect(apiMocks.createPlan).toHaveBeenCalledTimes(1);
    await act(async () => {
      renderer.update(
        <Harness
          episodeId={8}
          onConfirmed={onConfirmed}
          onValue={(value) => (controller = value)}
        />,
      );
    });
    await act(async () => {
      finish({
        plan: { ...plan(1, 1), status: "confirmed" },
        clips: [pendingClip()],
      });
      await saving;
    });
    expect(controller.data.plan?.episode_id).toBe(8);
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(apiMocks.createPlan).toHaveBeenCalledTimes(2);
  });

  it("resumes local materialization once for a confirmed Plan after a StrictMode reload", async () => {
    const confirmedPlan = {
      ...plan(1, 3),
      status: "confirmed" as const,
      confirmed_at: "2026-08-29T00:01:00Z",
    };
    const unfinished = pendingClip();
    const result = {
      plan: confirmedPlan,
      clips: [
        unfinished,
        { ...pendingClip(), id: 42, status: "ready_new" as const },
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
    expect(onConfirmed).toHaveBeenCalledWith({
      ...result,
      clips: [unfinished],
    });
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
