import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const practiceMocks = vi.hoisted(() => ({
  continuePracticeSession: vi.fn(),
  getPracticeDays: vi.fn(),
  getPracticeSession: vi.fn(),
  getPracticeToday: vi.fn(),
  recommendPracticeSession: vi.fn(),
}));

vi.mock("../../api/practice", () => practiceMocks);

vi.mock("../../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));

import PracticeView from "./PracticeView";

describe("PracticeView", () => {
  beforeEach(() => {
    practiceMocks.getPracticeToday.mockReset();
    practiceMocks.recommendPracticeSession.mockReset();
    practiceMocks.getPracticeDays.mockReset();
    practiceMocks.getPracticeSession.mockReset();
    practiceMocks.continuePracticeSession.mockReset();
    practiceMocks.getPracticeToday.mockResolvedValue({
      day: {
        id: 1,
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 0,
        total_minutes: 0,
        sessions: [],
      },
      settings: {
        user_id: "u1",
        feedback_language: "mixed",
        difficulty_preference: "auto",
        reflection_prompt_enabled: true,
        skeleton_hints_enabled: true,
      },
      active_session: null,
    });
    practiceMocks.recommendPracticeSession.mockResolvedValue({
      day: {
        id: 1,
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 1,
        total_minutes: 0,
        sessions: [],
      },
      session: {
        id: 2,
        day_id: 1,
        origin: "practice_page",
        status: "active",
        title: "Write one sentence about today",
        ai_recommended_goal: "Write one sentence about today",
        difficulty: "easy",
        context_snapshot: {},
        suggested_review_points: [],
        user_feedback: {},
        started_at: "2026-05-11T12:00:00Z",
        completed_at: null,
        steps: [],
      },
      recommendation: {
        goal: "Write one sentence about today",
        why_this_task: "It is the easiest start.",
        starter_prompt: "Write one English sentence about today.",
        expected_user_action: "Write one sentence.",
        difficulty: "easy",
        feedback_style: "light",
        next_step_policy: "minimum_then_optional",
      },
    });
    practiceMocks.getPracticeDays.mockResolvedValue({
      items: [
        {
          id: 1,
          local_date: "2026-05-11",
          timezone: "UTC",
          status: "active",
          daily_summary: "Practiced reasons.",
          daily_memory_summary: null,
          session_count: 1,
          total_minutes: 5,
          sessions: [
            {
              id: 3,
              day_id: 1,
              origin: "practice_page",
              status: "completed",
              title: "Describe today",
              ai_recommended_goal: "Describe today",
              difficulty: "core",
              context_snapshot: {},
              suggested_review_points: [],
              user_feedback: {},
              started_at: "2026-05-11T12:00:00Z",
              completed_at: "2026-05-11T12:05:00Z",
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
              ],
            },
          ],
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });
    practiceMocks.continuePracticeSession.mockResolvedValue({
      day: {
        id: 1,
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 2,
        total_minutes: 5,
        sessions: [],
      },
      session: {
        id: 4,
        day_id: 1,
        origin: "continuation",
        status: "active",
        title: "Continue from the saved sentence",
        ai_recommended_goal: "Continue from the saved sentence",
        difficulty: "easy",
        context_snapshot: {},
        suggested_review_points: [],
        user_feedback: {},
        started_at: "2026-05-11T12:10:00Z",
        completed_at: null,
        steps: [
          {
            id: 9,
            step_order: 1,
            step_type: "task",
            prompt: "Write one sentence from the saved context.",
            ai_response: {
              goal: "Continue from the saved sentence",
              why_this_task: "It builds on your last revision.",
            },
            metadata: {},
            created_at: "2026-05-11T12:10:00Z",
          },
        ],
      },
      recommendation: {
        goal: "Continue from the saved sentence",
        why_this_task: "It builds on your last revision.",
        starter_prompt: "Write one sentence from the saved context.",
        expected_user_action: "Write one sentence.",
        difficulty: "easy",
        feedback_style: "light",
        next_step_policy: "minimum_then_optional",
      },
    });
  });

  it("starts a focused practice session from one primary action", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PracticeView />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/one sentence is enough/i)).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: /start today's sentence/i }),
    );

    await waitFor(() => {
      expect(practiceMocks.recommendPracticeSession).toHaveBeenCalledWith(
        expect.objectContaining({ quick_action: "one_minute" }),
      );
    });
    expect(
      screen.queryByRole("button", { name: /ai choose for me/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Write one sentence about today")).toBeVisible();
    expect(
      screen.getByText("Write one English sentence about today."),
    ).toBeVisible();
  });

  it("opens a continued history session in the writing loop", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/practice?tab=history"]}>
        <PracticeView />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", { name: /practice from this again/i }),
    );

    await waitFor(() => {
      expect(practiceMocks.continuePracticeSession).toHaveBeenCalledWith(3);
    });
    expect(
      await screen.findByText("Continue from the saved sentence"),
    ).toBeVisible();
    expect(screen.getByText("Write one sentence from the saved context.")).toBeVisible();
    expect(screen.queryByText("No original output saved.")).not.toBeInTheDocument();
  });
});
