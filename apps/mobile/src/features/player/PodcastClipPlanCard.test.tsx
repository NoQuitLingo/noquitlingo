import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const planMocks = vi.hoisted(() => ({
  createPlan: vi.fn(),
  confirmPlan: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  podcastReviewApi: {
    createPlan: planMocks.createPlan,
    confirmPlan: planMocks.confirmPlan,
  },
}));

vi.mock("lucide-react-native", async () => {
  const ReactModule = await import("react");
  const { View } = await import("react-native");
  const Icon = (props: Record<string, unknown>) =>
    ReactModule.createElement(View, props);
  return { Check: Icon, Info: Icon, Scissors: Icon, Sparkles: Icon };
});

import { PodcastClipPlanCard } from "./PodcastClipPlanCard";

const PLAN = {
  id: 17,
  episode_id: 42,
  session_key: "podcast-session:123",
  batch_number: 1,
  revision: 1,
  status: "draft",
  coverage: 1,
  coverage_label: "Balanced",
  candidate_count: 4,
  selected_count: 2,
  manual_count: 1,
  estimated_minutes: 1,
  algorithm_version: "podcast-clip-plan-v2-semantic",
  candidates: [
    {
      candidate_key: "manual-one",
      start_seconds: 10,
      end_seconds: 18,
      transcript: "Manual Clip",
      previous_context: null,
      next_context: null,
      reasons: ["manual_clip"],
      score: 100,
      is_manual: true,
    },
    ...Array.from({ length: 3 }, (_, index) => ({
      candidate_key: `auto-${index}`,
      start_seconds: 20 + index * 10,
      end_seconds: 28 + index * 10,
      transcript: `Automatic Clip ${index}`,
      previous_context: null,
      next_context: null,
      reasons: ["lookup"],
      score: 10 - index,
      is_manual: false,
    })),
  ],
  created_at: "2026-08-29T10:00:00Z",
  confirmed_at: null,
};

describe("PodcastClipPlanCard", () => {
  beforeEach(() => {
    planMocks.createPlan.mockReset();
    planMocks.confirmPlan.mockReset();
    planMocks.createPlan.mockResolvedValue(PLAN);
    planMocks.confirmPlan.mockResolvedValue({
      plan: {
        ...PLAN,
        status: "confirmed",
        coverage: 2,
        coverage_label: "Deep",
        selected_count: 3,
        confirmed_at: "2026-08-29T10:05:00Z",
      },
      clips: [],
    });
  });

  it("builds a dynamic plan and confirms the selected coverage", async () => {
    render(
      <PodcastClipPlanCard episodeId={42} sessionKey="podcast-session:123" />,
    );

    await waitFor(() => {
      expect(
        screen.getByText("4 useful moments · repeats merged"),
      ).toBeTruthy();
    });
    expect(screen.getByText("Save 2 Clips")).toBeTruthy();
    expect(planMocks.createPlan).toHaveBeenCalledWith(42, {
      session_key: "podcast-session:123",
      coverage: 1,
      observations: [],
    });

    fireEvent(screen.getByLabelText("Clip coverage"), "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    expect(screen.getAllByText("Deep").length).toBeGreaterThan(0);
    fireEvent.press(screen.getByText("Save 3 Clips"));

    await waitFor(() => {
      expect(planMocks.confirmPlan).toHaveBeenCalledWith(17, {
        coverage: 2,
        planRevision: 1,
        idempotencyKey: "podcast-clip:podcast-session:123:1",
        selectedCandidateKeys: ["manual-one", "auto-0", "auto-1"],
      });
      expect(screen.getByText("3 Clips saved")).toBeTruthy();
      expect(
        screen.getByLabelText("Clip coverage").props.accessibilityState,
      ).toEqual({ disabled: true });
    });
  });
});
