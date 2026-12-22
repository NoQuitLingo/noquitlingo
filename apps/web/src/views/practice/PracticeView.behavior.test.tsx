import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const practiceMocks = vi.hoisted(() => ({
  continuePracticeSession: vi.fn(),
  getPracticeDays: vi.fn(),
  getPracticeSessionContext: vi.fn(),
  getPracticeSession: vi.fn(),
  getPracticeToday: vi.fn(),
  postPracticeTurn: vi.fn(),
  recommendPracticeSession: vi.fn(),
}));

vi.mock("../../api/practice", () => practiceMocks);
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({ state: { settings: { learningLanguage: "en" } } }),
}));

vi.mock("../../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));

import PracticeView from "./PracticeView";

describe("PracticeView", () => {
  beforeEach(() => {
    practiceMocks.getPracticeToday.mockReset();
    practiceMocks.recommendPracticeSession.mockReset();
    practiceMocks.getPracticeDays.mockReset();
    practiceMocks.getPracticeSessionContext.mockReset();
    practiceMocks.getPracticeSession.mockReset();
    practiceMocks.continuePracticeSession.mockReset();
    practiceMocks.postPracticeTurn.mockReset();
    practiceMocks.getPracticeToday.mockResolvedValue({
      day: {
        id: 1,
        learning_language: "en",
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 0,
        total_minutes: 0,
        sessions: [],
      },
      settings: {
        user_id: "u1",
        feedback_mode: "bilingual",
        difficulty_preference: "auto",
        reflection_prompt_enabled: true,
        skeleton_hints_enabled: true,
      },
      active_session: null,
    });
    practiceMocks.recommendPracticeSession.mockResolvedValue({
      day: {
        id: 1,
        learning_language: "en",
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 1,
        total_minutes: 0,
        sessions: [],
      },
      session: {
        id: 2,
        learning_language: "en",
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
    practiceMocks.getPracticeSession.mockResolvedValue({
      id: 3,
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
    });
    practiceMocks.getPracticeSessionContext.mockResolvedValue({
      session_id: 2,
      summary: "Write one sentence about today",
      sections: [
        {
          title: "Current recommendation",
          items: ["Uses today's quick-start goal."],
        },
      ],
    });
    practiceMocks.getPracticeDays.mockResolvedValue({
      items: [
        {
          id: 1,
          learning_language: "en",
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
              learning_language: "en",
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
        learning_language: "en",
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 2,
        total_minutes: 5,
        sessions: [],
      },
      session: {
        id: 4,
        learning_language: "en",
        day_id: 1,
        origin: "continuation",
        status: "active",
        title: "Continue from the saved sentence",
        ai_recommended_goal: "Continue from the saved sentence",
        difficulty: "easy",
        context_snapshot: {
          source_session: {
            id: 3,
            title: "Describe today",
            ai_recommended_goal: "Describe today",
            context_snapshot: {
              request: {
                check_in: "I had a tiring workday.",
              },
            },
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
          },
        },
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows safe retryable copy when Practice cannot load", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    practiceMocks.getPracticeToday.mockRejectedValue(
      new Error("GET /practice/today?authorization=secret failed"),
    );

    render(
      <MemoryRouter>
        <PracticeView />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load Practice. Try again.",
    );
    expect(screen.queryByText(/authorization=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(practiceMocks.getPracticeToday).toHaveBeenCalledTimes(2),
    );
  });

  it("opens today's practice directly in a chat loop", async () => {
    render(
      <MemoryRouter>
        <PracticeView />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/practice conversation/i)).toBeVisible();

    await waitFor(() => {
      expect(practiceMocks.recommendPracticeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          learning_language: "en",
          quick_action: "one_minute",
        }),
      );
    });
    expect(
      screen.queryByRole("button", { name: /start writing/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /ai choose for me/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /history/i })).toBeVisible();
    expect(screen.getByText("It is the easiest start.")).toBeVisible();
    expect(
      screen.getByText("Write one English sentence about today."),
    ).toBeVisible();
    expect(
      screen.getByRole("log", { name: /practice conversation/i }),
    ).toBeVisible();
    expect(screen.getByRole("textbox", { name: /message/i })).toBeVisible();
  });

  it("does not start English practice when a requested session language is unsupported", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    practiceMocks.getPracticeSession.mockRejectedValueOnce(
      new Error("learning_language_unsupported"),
    );
    render(
      <MemoryRouter initialEntries={["/practice?session_id=3"]}>
        <PracticeView />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect((await screen.findAllByText("I tired today."))[0]).toBeVisible();
    expect(practiceMocks.recommendPracticeSession).not.toHaveBeenCalled();
  });

  it("restores a history session with saved progress", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/practice?tab=history"]}>
        <PracticeView />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", { name: /describe today/i }),
    );

    await waitFor(() => {
      expect(practiceMocks.getPracticeSession).toHaveBeenCalledWith(3);
    });
    expect((await screen.findAllByText("I tired today."))[0]).toBeVisible();
    expect(screen.getAllByText("Use be before tired.")[0]).toBeVisible();
    expect(screen.getAllByText("I am tired today.")[0]).toBeVisible();
    expect(practiceMocks.continuePracticeSession).not.toHaveBeenCalled();
  });

  it("restores a history session without creating a variation", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/practice?tab=history"]}>
        <PracticeView />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", { name: /describe today/i }),
    );

    await waitFor(() => {
      expect(practiceMocks.getPracticeSession).toHaveBeenCalledWith(3);
    });
    expect(practiceMocks.continuePracticeSession).not.toHaveBeenCalled();
    expect(screen.getByText("Use be before tired.")).toBeVisible();
    expect(screen.getAllByText("I am tired today.")[0]).toBeVisible();
    expect(screen.getByRole("textbox", { name: /message/i })).toBeVisible();
  });

  it("starts a new variation from history when requested", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/practice?tab=history"]}>
        <PracticeView />
      </MemoryRouter>,
    );

    await user.click(
      await screen.findByRole("button", { name: /start new from this/i }),
    );

    await waitFor(() => {
      expect(practiceMocks.continuePracticeSession).toHaveBeenCalledWith(
        3,
        expect.objectContaining({
          learning_language: "en",
          timezone: expect.any(String),
        }),
      );
    });
    expect(
      await screen.findByText("It builds on your last revision."),
    ).toBeVisible();
    expect(
      screen.getByText("Write one sentence from the saved context."),
    ).toBeVisible();
  });

  it("keeps a newly started session visible after switching tabs", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PracticeView />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText("Write one English sentence about today."),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: /history/i }));
    await user.click(
      await screen.findByRole("button", { name: /^conversation$/i }),
    );

    expect(
      screen.getByText("Write one English sentence about today."),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /start writing/i }),
    ).not.toBeInTheDocument();
  });

  it("refreshes the active session when returning to today", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PracticeView />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText("Write one English sentence about today."),
    ).toBeVisible();
    practiceMocks.getPracticeSession.mockResolvedValueOnce({
      id: 2,
      learning_language: "en",
      day_id: 1,
      origin: "practice_page",
      status: "completed",
      title: "Write one sentence about today",
      ai_recommended_goal: "Write one sentence about today",
      difficulty: "easy",
      context_snapshot: {},
      summary: "Completed a short practice loop.",
      suggested_review_points: [],
      user_feedback: {},
      started_at: "2026-05-11T12:00:00Z",
      completed_at: "2026-05-11T12:05:00Z",
      steps: [
        {
          id: 1,
          step_order: 1,
          step_type: "revision",
          user_input: "I am tired today.",
          ai_response: {},
          metadata: {},
          created_at: "2026-05-11T12:03:00Z",
        },
      ],
    });

    await user.click(screen.getByRole("button", { name: /history/i }));
    await user.click(
      await screen.findByRole("button", { name: /^conversation$/i }),
    );

    await waitFor(() => {
      expect(practiceMocks.getPracticeSession).toHaveBeenCalledWith(2);
    });
    expect((await screen.findAllByText("I am tired today."))[0]).toBeVisible();
  });

  it("shows readable injected context for the current conversation", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PracticeView />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText("Write one English sentence about today."),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: /context/i }));

    await waitFor(() => {
      expect(practiceMocks.getPracticeSessionContext).toHaveBeenCalledWith(2);
    });
    expect(
      await screen.findByText(/what noquitlingo is using now/i),
    ).toBeVisible();
    expect(screen.getByText("Current recommendation")).toBeVisible();
    expect(screen.getByText("Uses today's quick-start goal.")).toBeVisible();
  });
});
