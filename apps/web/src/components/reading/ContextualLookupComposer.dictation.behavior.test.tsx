// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ContextualLookupConversationViewModel } from "@noquitlingo/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../ui/Toast";
import { ContextualLookupComposer } from "./ContextualLookupConversation";

const dictation = vi.hoisted(() => ({
  available: true,
  canStart: true,
  error: null as string | null,
  isActive: false,
  phase: "idle" as "idle" | "connecting" | "listening" | "finalizing" | "error",
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
}));

vi.mock("../../contextualLookup/useRealtimeDictation", () => ({
  useRealtimeDictation: () => dictation,
}));

const conversation: ContextualLookupConversationViewModel = {
  data: {
    messages: [],
    status: "idle",
    error: null,
    canSubmit: true,
    remainingTurns: 10,
    maxTurns: 10,
  },
  actions: {
    submit: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    reset: vi.fn(),
  },
};

function renderComposer() {
  return render(
    <ContextualLookupComposer
      conversation={conversation}
      sessionKey="lookup-1"
    />,
    { wrapper: ToastProvider },
  );
}

describe("ContextualLookupComposer dictation", () => {
  beforeEach(() => {
    cleanup();
    dictation.available = true;
    dictation.canStart = true;
    dictation.error = null;
    dictation.isActive = false;
    dictation.phase = "idle";
    dictation.start.mockClear();
    dictation.stop.mockClear();
  });

  it("places voice input immediately before the send action", () => {
    renderComposer();

    const voice = screen.getByRole("button", { name: "Start voice input" });
    const send = screen.getByRole("button", {
      name: "Send follow-up question",
    });
    expect(voice.nextElementSibling).toBe(send);
    fireEvent.click(voice);
    expect(dictation.start).toHaveBeenCalledTimes(1);
  });

  it("locks editing and sending while a spoken hypothesis is active", () => {
    dictation.canStart = false;
    dictation.isActive = true;
    dictation.phase = "listening";
    renderComposer();

    expect(
      (screen.getByLabelText("Ask a follow-up question") as HTMLTextAreaElement)
        .readOnly,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Send follow-up question",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
    expect(dictation.stop).toHaveBeenCalledTimes(1);
  });

  it("does not render a dead microphone when capability is unavailable", () => {
    dictation.available = false;
    renderComposer();
    expect(
      screen.queryByRole("button", { name: "Start voice input" }),
    ).toBeNull();
  });
});
