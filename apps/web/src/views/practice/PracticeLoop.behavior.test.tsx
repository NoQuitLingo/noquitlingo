import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  postPracticeTurn: vi.fn(),
}));

vi.mock("../../api/practice", () => api);

import PracticeStepper from "./PracticeStepper";
import type { PracticeSession } from "./types";

const session = (
  overrides: Partial<PracticeSession> = {},
): PracticeSession => ({
  id: 2,
  learning_language: "en",
  day_id: 1,
  origin: "practice_page",
  status: "active",
  title: "Write one sentence about today",
  ai_recommended_goal: "Write one sentence about today",
  difficulty: "easy",
  context_snapshot: {},
  summary: null,
  suggested_review_points: [],
  user_feedback: {},
  started_at: "2026-05-11T12:00:00Z",
  completed_at: null,
  steps: [
    {
      id: 1,
      step_order: 1,
      step_type: "task",
      prompt: "Write one sentence about today.",
      ai_response: {
        why_this_task: "This keeps the task small.",
        starter_prompt: "Write one sentence about today.",
      },
      metadata: {},
      created_at: "2026-05-11T12:00:00Z",
    },
  ],
  ...overrides,
});

describe("PracticeStepper", () => {
  beforeEach(() => {
    api.postPracticeTurn.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("restores the draft and hides transport details when sending fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    api.postPracticeTurn.mockRejectedValueOnce(
      new Error("POST /practice?token=secret failed"),
    );
    render(<PracticeStepper session={session()} />);

    const textbox = screen.getByRole("textbox", { name: /message/i });
    await user.type(textbox, "Please keep this draft.");
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't send that message. Your draft was restored; try again.",
    );
    expect(textbox).toHaveValue("Please keep this draft.");
    expect(screen.queryByText(/token=secret/i)).toBeNull();
  });

  it("sends natural language as a conversation turn", async () => {
    const user = userEvent.setup();
    const updatedSession = session({
      steps: [
        ...session().steps,
        {
          id: 2,
          step_order: 2,
          step_type: "user_message",
          user_input: "I tired today because sleep late.",
          ai_response: {},
          metadata: {},
          created_at: "2026-05-11T12:01:00Z",
        },
        {
          id: 3,
          step_order: 3,
          step_type: "assistant_message",
          prompt: "Good start. Say: I am tired today because I slept late.",
          ai_response: {
            assistant_message:
              "Good start. Say: I am tired today because I slept late.",
            next_action: "give_feedback",
            context_used: [],
            loop_state: {},
            suggested_memory_candidates: [],
          },
          metadata: {},
          created_at: "2026-05-11T12:02:00Z",
        },
      ],
    });
    api.postPracticeTurn.mockResolvedValue({
      session: updatedSession,
      assistant_step: updatedSession.steps[2],
      context: { session_id: 2, summary: "Practice", sections: [] },
      turn: updatedSession.steps[2].ai_response,
    });
    const handleSessionUpdated = vi.fn();
    render(
      <PracticeStepper
        session={session()}
        onSessionUpdated={handleSessionUpdated}
      />,
    );

    expect(
      screen.getByRole("log", { name: /practice conversation/i }),
    ).toBeVisible();
    expect(screen.getByRole("textbox", { name: /message/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /^send$/i })).toBeDisabled();

    await user.type(
      screen.getByRole("textbox", { name: /message/i }),
      "I tired today because sleep late.",
    );
    expect(screen.getByText("Write one sentence about today.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => {
      expect(api.postPracticeTurn).toHaveBeenCalledWith(2, {
        message: "I tired today because sleep late.",
      });
    });
    expect(handleSessionUpdated).toHaveBeenCalledWith(updatedSession);
    expect(
      await screen.findByText(/I am tired today because I slept late/i),
    ).toBeVisible();
    expect(screen.queryByText(/done for today/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /practice one more/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /past sentences/i }),
    ).not.toBeInTheDocument();
  });

  it("restores saved progress from existing session steps", () => {
    render(
      <PracticeStepper
        session={session({
          id: 3,
          status: "completed",
          title: "Describe today",
          ai_recommended_goal: "Describe today",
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
              ai_response: {
                positive_note: "You made a clear attempt.",
                one_priority_fix: "Use be before tired.",
                natural_version: "I am tired today.",
                revision_prompt: "Rewrite it once.",
              },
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
        })}
      />,
    );

    expect(screen.getAllByText("I tired today.")[0]).toBeVisible();
    expect(screen.getAllByText("Use be before tired.")[0]).toBeVisible();
    expect(screen.getAllByText("I am tired today.")[0]).toBeVisible();
    expect(screen.getByRole("button", { name: /^send$/i })).toBeVisible();
  });

  it("does not expose old manual completion actions", () => {
    render(
      <PracticeStepper
        session={session({
          status: "completed",
          steps: [
            ...session().steps,
            {
              id: 2,
              step_order: 2,
              step_type: "revision",
              user_input: "I am tired today.",
              ai_response: {},
              metadata: {},
              created_at: "2026-05-11T12:03:00Z",
            },
          ],
        })}
      />,
    );

    expect(
      screen.queryByRole("button", { name: /continue this idea/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /done for today/i }),
    ).not.toBeInTheDocument();
  });
});
