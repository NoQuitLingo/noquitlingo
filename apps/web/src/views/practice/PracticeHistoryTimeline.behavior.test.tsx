import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getPracticeDays: vi.fn(),
  continuePracticeSession: vi.fn(),
}));

vi.mock("../../api/practice", () => api);

import PracticeHistoryTimeline from "./PracticeHistoryTimeline";

describe("PracticeHistoryTimeline", () => {
  beforeEach(() => {
    api.getPracticeDays.mockReset();
    api.continuePracticeSession.mockReset();
    api.getPracticeDays.mockResolvedValue({
      items: [
        {
          id: 1,
          learning_language: "en",
          local_date: "2026-05-11",
          timezone: "UTC",
          status: "active",
          daily_summary: "Practiced reasons and ongoing states.",
          daily_memory_summary: "Skeleton hints worked well.",
          session_count: 2,
          total_minutes: 6,
          sessions: [
            {
              id: 3,
              learning_language: "en",
              day_id: 1,
              origin: "continuation",
              status: "active",
              title: "Continue from the saved sentence",
              ai_recommended_goal: "Continue from the saved sentence",
              difficulty: "easy",
              context_snapshot: {},
              summary: null,
              suggested_review_points: [],
              user_feedback: {},
              started_at: "2026-05-11T12:08:00Z",
              completed_at: null,
              steps: [
                {
                  id: 4,
                  step_order: 1,
                  step_type: "task",
                  prompt: "Write one sentence from the saved context.",
                  ai_response: {},
                  metadata: {},
                  created_at: "2026-05-11T12:08:00Z",
                },
              ],
            },
            {
              id: 2,
              learning_language: "en",
              day_id: 1,
              origin: "practice_page",
              status: "completed",
              title: "Describe today",
              ai_recommended_goal: "Describe today",
              difficulty: "core",
              context_snapshot: {},
              summary: "The user improved the sentence.",
              suggested_review_points: [],
              user_feedback: { labels: ["useful"] },
              started_at: "2026-05-11T12:00:00Z",
              completed_at: "2026-05-11T12:06:00Z",
              steps: [
                {
                  id: 1,
                  step_order: 1,
                  step_type: "user_output",
                  user_input: "I tired today.",
                  ai_response: {},
                  metadata: {},
                  created_at: "2026-05-11T12:01:00Z",
                },
                {
                  id: 2,
                  step_order: 2,
                  step_type: "ai_feedback",
                  ai_response: { one_priority_fix: "Use be before tired." },
                  metadata: {},
                  created_at: "2026-05-11T12:02:00Z",
                },
                {
                  id: 3,
                  step_order: 3,
                  step_type: "revision",
                  user_input: "I am tired today.",
                  ai_response: {},
                  metadata: {},
                  created_at: "2026-05-11T12:03:00Z",
                },
              ],
            },
          ],
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("offers a safe retry when history cannot load", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    api.getPracticeDays.mockRejectedValue(
      new Error("GET C:\\private\\history.json?token=secret failed"),
    );

    render(
      <PracticeHistoryTimeline
        learningLanguage="en"
        onRestoreSession={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load your practice history. Try again.",
    );
    expect(screen.queryByText(/private|token=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.getPracticeDays).toHaveBeenCalledTimes(2));
  });

  it("shows day summaries and enough session content while scrolling", async () => {
    render(
      <PracticeHistoryTimeline
        learningLanguage="en"
        onRestoreSession={vi.fn()}
      />,
    );

    expect(await screen.findByText(/Practiced reasons/i)).toBeVisible();
    expect(screen.getByText("I am tired today.")).toBeVisible();
    expect(screen.getByText("Use be before tired.")).toBeVisible();
    expect(
      screen.getByText(/May 11, 2026 · 1 conversation · 6m/i),
    ).toBeVisible();
    expect(
      screen.queryByText("Continue from the saved sentence"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("No feedback summary yet."),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /continue conversation/i }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /start new from this/i }),
    ).toBeVisible();
  });

  it("does not show empty placeholder days as history", async () => {
    api.getPracticeDays.mockResolvedValueOnce({
      items: [
        {
          id: 1,
          learning_language: "en",
          local_date: "2026-05-12",
          timezone: "UTC",
          status: "active",
          daily_summary: null,
          daily_memory_summary: null,
          session_count: 0,
          total_minutes: 0,
          sessions: [],
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });

    render(
      <PracticeHistoryTimeline
        learningLanguage="en"
        onRestoreSession={vi.fn()}
      />,
    );

    expect(await screen.findByText(/no practice history yet/i)).toBeVisible();
    expect(screen.queryByText("Practice day")).not.toBeInTheDocument();
  });
});
