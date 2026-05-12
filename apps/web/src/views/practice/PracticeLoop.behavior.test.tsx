import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  appendPracticeStep: vi.fn(),
  completePracticeSession: vi.fn(),
  requestPracticeAIFeedback: vi.fn(),
}));

vi.mock("../../api/practice", () => api);

import PracticeStepper from "./PracticeStepper";

describe("PracticeStepper", () => {
  beforeEach(() => {
    api.appendPracticeStep.mockReset();
    api.completePracticeSession.mockReset();
    api.requestPracticeAIFeedback.mockReset();
    api.requestPracticeAIFeedback.mockResolvedValue({
      positive_note: "You made a clear attempt.",
      one_priority_fix: "Use be before tired.",
      natural_version: "I am tired today because I slept late.",
      revision_prompt: "Rewrite it once with be before tired.",
      suggested_memory_candidates: [],
    });
    api.appendPracticeStep.mockResolvedValue({});
    api.completePracticeSession.mockResolvedValue({});
  });

  it("keeps the active practice loop conversational without done actions", async () => {
    const user = userEvent.setup();
    const handleNextPrompt = vi.fn().mockResolvedValue(undefined);
    render(
      <PracticeStepper
        sessionId={2}
        goal="Write one sentence about today"
        whyThisTask="This keeps the task small."
        starterPrompt="Write one sentence about today."
        onPracticeOneMore={handleNextPrompt}
      />,
    );

    expect(
      screen.getByRole("log", { name: /practice conversation/i }),
    ).toBeVisible();
    expect(screen.getByRole("textbox", { name: /message/i })).toBeVisible();
    expect(
      screen.getByRole("button", { name: /send for feedback/i }),
    ).toBeDisabled();

    await user.type(
      screen.getByRole("textbox", { name: /message/i }),
      "I tired today because sleep late.",
    );
    expect(screen.getByText("Write one sentence about today")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /send for feedback/i }));

    expect(await screen.findByText("Use be before tired.")).toBeVisible();
    expect(screen.getByRole("textbox", { name: /message/i })).toHaveValue("");
    await user.type(
      screen.getByRole("textbox", { name: /message/i }),
      "I am tired today because I slept late.",
    );
    await user.click(
      screen.getByRole("button", { name: /send revision/i }),
    );

    await waitFor(() => {
      expect(api.completePracticeSession).toHaveBeenCalled();
    });
    expect(handleNextPrompt).toHaveBeenCalled();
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
        sessionId={3}
        goal="Describe today"
        starterPrompt="Write one sentence about today."
        status="completed"
        mode="restored"
        initialSteps={[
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
        ]}
      />,
    );

    expect(screen.getAllByText("I tired today.")[0]).toBeVisible();
    expect(screen.getAllByText("Use be before tired.")[0]).toBeVisible();
    expect(screen.getAllByText("I am tired today.")[0]).toBeVisible();
    expect(screen.getByText(/review sentence/i)).toBeVisible();
  });

  it("offers continuation instead of exit-first actions when reviewing a saved sentence", () => {
    const handleContinue = vi.fn();
    render(
      <PracticeStepper
        sessionId={3}
        goal="Describe today"
        starterPrompt="Write one sentence about today."
        status="completed"
        initialSteps={[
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
        ]}
        mode="restored"
        onContinueIdea={handleContinue}
      />,
    );

    expect(
      screen.getByRole("button", { name: /continue this idea/i }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /done for today/i }),
    ).not.toBeInTheDocument();
  });
});
