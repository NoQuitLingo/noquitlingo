import { StrictMode, useState, type ComponentProps } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePodcastClipPlan } from "@noquitlingo/shared";
import { ClipReviewSeekControls } from "./ClipReviewSeekControls";

const planApiMocks = vi.hoisted(() => ({
  createPlan: vi.fn(),
  confirmPlan: vi.fn(),
}));

vi.mock("@noquitlingo/api", async () => {
  const actual =
    await vi.importActual<typeof import("@noquitlingo/api")>(
      "@noquitlingo/api",
    );
  return {
    ...actual,
    podcastReviewApi: {
      ...actual.podcastReviewApi,
      createPlan: planApiMocks.createPlan,
      confirmPlan: planApiMocks.confirmPlan,
    },
  };
});

import {
  PodcastClipButton,
  PodcastClipMaterializationStatus,
  PodcastClipPlan,
  PodcastClipPlanControllerView,
  PodcastClipReviewCard,
  PodcastReviewInventorySummary,
  type PodcastClipCoverage,
} from "./PodcastReviewClipSurfaces";

const planFixture = {
  id: 17,
  episode_id: 42,
  session_key: "podcast-episode:42",
  learning_language: "en" as const,
  batch_number: 1,
  revision: 1,
  status: "draft" as const,
  coverage: 1,
  coverage_label: "Balanced",
  candidate_count: 34,
  selected_count: 18,
  manual_count: 3,
  estimated_minutes: 11,
  algorithm_version: "podcast-clip-plan-v2-semantic",
  candidates: Array.from({ length: 34 }, (_, index) => ({
    candidate_key: `candidate-${index}`,
    start_seconds: index * 10,
    end_seconds: index * 10 + 8,
    transcript: `Clip ${index}`,
    previous_context: null,
    next_context: null,
    reasons: [index < 3 ? "manual_clip" : "lookup"],
    score: 100 - index,
    is_manual: index < 3,
  })),
  created_at: "2026-08-29T12:00:00Z",
  confirmed_at: null,
};

function SharedControllerSurfaces() {
  const controller = usePodcastClipPlan({ episodeId: 42 });
  return (
    <>
      <PodcastClipPlanControllerView controller={controller} />
      <PodcastClipPlanControllerView controller={controller} />
    </>
  );
}

function ControlledPlan({
  onSave,
}: {
  onSave: ComponentProps<typeof PodcastClipPlan>["onSave"];
}) {
  const [coverage, setCoverage] = useState<PodcastClipCoverage>(1);
  return (
    <PodcastClipPlan
      totalCandidates={34}
      manualClipCount={3}
      coverage={coverage}
      onCoverageChange={setCoverage}
      onSave={onSave}
    />
  );
}

describe("Podcast Review V1 surfaces", () => {
  beforeEach(() => {
    planApiMocks.createPlan.mockReset();
    planApiMocks.confirmPlan.mockReset();
  });

  it("uses one shared plan request for responsive duplicate surfaces", async () => {
    planApiMocks.createPlan
      .mockResolvedValueOnce(planFixture)
      .mockResolvedValue({
        ...planFixture,
        id: 18,
        batch_number: 2,
        candidate_count: 16,
        manual_count: 0,
        selected_count: 0,
        candidates: planFixture.candidates
          .slice(18)
          .map((candidate, index) => ({
            ...candidate,
            minimum_coverage: index < 9 ? 2 : 3,
          })),
      });
    planApiMocks.confirmPlan.mockResolvedValue({
      plan: {
        ...planFixture,
        status: "confirmed",
        confirmed_at: "2026-08-29T12:01:00Z",
      },
      clips: [],
    });

    render(
      <StrictMode>
        <SharedControllerSurfaces />
      </StrictMode>,
    );

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Save 18 Clips" }),
      ).toHaveLength(2),
    );
    expect(planApiMocks.createPlan).toHaveBeenCalledOnce();
    expect(planApiMocks.createPlan).toHaveBeenCalledWith(42, {
      session_key: "podcast-episode:42",
      learning_language: "en" as const,
      coverage: 1,
      observations: [],
    });

    fireEvent.click(
      screen.getAllByRole("button", { name: "Save 18 Clips" })[0],
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Save 0 Clips" }),
      ).toHaveLength(2),
    );
    for (const button of screen.getAllByRole("button", {
      name: "Save 0 Clips",
    })) {
      expect(button).toBeDisabled();
    }
    const slider = screen.getAllByRole("slider", { name: "Coverage" })[0];
    expect(slider).toBeEnabled();
    fireEvent.change(slider, { target: { value: "2" } });
    expect(
      screen.getAllByRole("button", { name: "Save 9 Clips" }),
    ).toHaveLength(2);
    expect(planApiMocks.confirmPlan).toHaveBeenCalledOnce();
    expect(planApiMocks.confirmPlan).toHaveBeenCalledWith(
      17,
      expect.objectContaining({
        planRevision: 1,
        selectedCandidateKeys: planFixture.candidates
          .slice(0, 18)
          .map((candidate) => candidate.candidate_key),
      }),
    );
  });

  it("restores a confirmed plan and resumes its idempotent materialization", async () => {
    const confirmedPlan = {
      ...planFixture,
      status: "confirmed" as const,
      confirmed_at: "2026-08-29T12:01:00Z",
    };
    planApiMocks.createPlan.mockResolvedValue(confirmedPlan);
    planApiMocks.confirmPlan.mockResolvedValue({
      plan: confirmedPlan,
      clips: [],
    });

    render(<SharedControllerSurfaces />);

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "18 Clips saved" }),
      ).toHaveLength(2),
    );
    for (const slider of screen.getAllByRole("slider", { name: "Coverage" })) {
      expect(slider).toBeEnabled();
    }
    expect(planApiMocks.confirmPlan).toHaveBeenCalledOnce();
    expect(planApiMocks.confirmPlan).toHaveBeenCalledWith(17, {
      coverage: 1,
      idempotencyKey: "podcast-clip:podcast-episode:42:1",
      planRevision: 1,
      selectedCandidateKeys: planFixture.candidates
        .slice(0, 18)
        .map((candidate) => candidate.candidate_key),
    });
  });

  it("updates the exact clip count as coverage changes", () => {
    const onSave = vi.fn();
    render(<ControlledPlan onSave={onSave} />);

    expect(screen.getByText("18 of 34 selected")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("slider", { name: "Coverage" }), {
      target: { value: "3" },
    });

    expect(screen.getByText("34 of 34 selected")).toBeInTheDocument();
    expect(screen.getAllByText("All")).toHaveLength(1);
    expect(screen.getByRole("slider", { name: "Coverage" })).toHaveAttribute(
      "aria-valuetext",
      "All, 34 Clips",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save 34 Clips" }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ clipCount: 34, coverageKey: "all" }),
    );
  });

  it("exposes Clip as one icon action with a pressed state", () => {
    const onToggle = vi.fn();
    render(<PodcastClipButton clipped={false} onToggle={onToggle} />);

    const clipButton = screen.getByRole("button", {
      name: "Clip this moment (C)",
    });
    expect(clipButton).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(clipButton);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("keeps sync details collapsed until requested", () => {
    const onToggleSyncDetails = vi.fn();
    const { rerender } = render(
      <PodcastReviewInventorySummary
        dueCount={6}
        readyCount={18}
        pendingSyncCount={2}
        onToggleSyncDetails={onToggleSyncDetails}
      />,
    );

    expect(
      screen.queryByText(
        "Keep the downloaded audio on the device that created these Clips. They enter New after audio sync finishes.",
      ),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", {
        name: "2 Clips waiting to sync",
      }),
    );
    expect(onToggleSyncDetails).toHaveBeenCalledOnce();

    rerender(
      <PodcastReviewInventorySummary
        dueCount={6}
        readyCount={18}
        pendingSyncCount={2}
        syncDetailsVisible
        onToggleSyncDetails={onToggleSyncDetails}
      />,
    );
    expect(
      screen.getByText(
        "Keep the downloaded audio on the device that created these Clips. They enter New after audio sync finishes.",
      ),
    ).toBeInTheDocument();
  });

  it("shows incremental preparation and preserves partial success when paused", () => {
    const { rerender } = render(
      <PodcastClipMaterializationStatus
        progress={{
          phase: "encoding",
          total: 4,
          encoded: 1,
          uploaded: 1,
          failed: 0,
          pending: 0,
          currentClipId: 2,
          pauseReason: null,
          message: null,
        }}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Preparing Clip 2 of 4 on this device",
    );

    rerender(
      <PodcastClipMaterializationStatus
        progress={{
          phase: "paused",
          total: 4,
          encoded: 3,
          uploaded: 2,
          failed: 1,
          pending: 1,
          currentClipId: null,
          pauseReason: "network",
          message: null,
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "2 ready, 1 failed, 1 waiting. Reconnect to continue.",
    );
  });

  it("shows failed sync as a recoverable icon action", () => {
    const onRetrySync = vi.fn();
    render(
      <PodcastReviewInventorySummary
        dueCount={0}
        readyCount={0}
        uploadFailedCount={2}
        onRetrySync={onRetrySync}
      />,
    );

    expect(
      screen.getByText(/2 Clips need sync from their source device/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry Clip sync" }));
    expect(onRetrySync).toHaveBeenCalledOnce();
  });

  it("cycles the saved Clip repeat button through A, B, AB, and back to A", () => {
    const element = document.createElement("audio");
    Object.defineProperty(element, "duration", { value: 8 });
    const onStart = vi.fn();
    render(
      <ClipReviewSeekControls
        audio={{ current: element }}
        uri=""
        onStart={onStart}
        playing={false}
        durationLabel="8 sec"
        passageActions={null}
        transport={{ replay: null, play: null, rate: null }}
      />,
    );
    const button = (name: string) => screen.getByRole("button", { name });

    expect(button("Set A point")).toHaveTextContent(/^A$/);
    fireEvent.click(button("Set A point"));
    expect(button("Set B point")).toHaveTextContent(/^B$/);

    element.currentTime = 0.5;
    fireEvent.click(button("Set B point"));
    const close = button("Close A–B loop");
    expect(close).toHaveTextContent(/^AB$/);
    expect(close).toHaveAttribute("aria-pressed", "true");
    expect(element.currentTime).toBe(0);
    expect(onStart).toHaveBeenCalledOnce();

    fireEvent.click(close);
    expect(button("Set A point")).toHaveTextContent(/^A$/);
  });

  it("reveals the Desktop transcript without a hide action and keeps outcomes explicit", () => {
    const onRevealTranscript = vi.fn();
    const onUnderstood = vi.fn();
    const onStillUnclear = vi.fn();
    const props = {
      title: "Reduced sounds",
      sourceTitle: "Clear Speech Lab",
      durationLabel: "12 sec",
      playing: false,
      playbackRate: 1 as const,
      transcript: "Listeners predict the reduced sounds.",
      previousContext: "Listen to this example.",
      audio: { current: null },
      seek: { uri: "", onStart: vi.fn() },
      onTogglePlay: vi.fn(),
      onReplay: vi.fn(),
      onToggleSpeed: vi.fn(),
      onRevealTranscript,
      onUnderstood,
      onStillUnclear,
    };
    const { rerender } = render(
      <PodcastClipReviewCard {...props} transcriptVisible={false} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reveal transcript" }));
    expect(onRevealTranscript).toHaveBeenCalledOnce();

    rerender(<PodcastClipReviewCard {...props} transcriptVisible />);
    expect(screen.getByText(props.transcript)).toBeVisible();
    expect(screen.getByText(props.previousContext)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Hide transcript" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Still unclear" }));
    fireEvent.click(screen.getByRole("button", { name: "Understood" }));

    expect(onStillUnclear).toHaveBeenCalledOnce();
    expect(onUnderstood).toHaveBeenCalledOnce();
  });
});
