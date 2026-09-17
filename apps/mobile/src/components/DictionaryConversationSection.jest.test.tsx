import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import type { ContextualLookupConversationViewModel } from "@lumoralingo/shared";
import { Pressable, StyleSheet } from "react-native";
import { cssInterop } from "nativewind";

import { DictionaryConversationComposer } from "./DictionaryConversationSection";

const mockDictation = {
  available: true,
  canStart: true,
  error: null as string | null,
  isActive: false,
  phase: "idle" as "idle" | "connecting" | "listening" | "finalizing" | "error",
  start: jest.fn(async () => undefined),
  stop: jest.fn(async () => undefined),
};

jest.mock("../features/contextualLookup/useRealtimeDictation", () => ({
  useRealtimeDictation: () => mockDictation,
}));

jest.mock("lucide-react-native", () => ({
  Mic: () => null,
  RefreshCw: () => null,
  Send: () => null,
  Square: () => null,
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
    submit: jest.fn(),
    retry: jest.fn(),
    cancel: jest.fn(),
    reset: jest.fn(),
  },
};

describe("DictionaryConversationComposer dictation", () => {
  beforeAll(() => {
    cssInterop(Pressable, { className: "style" });
  });

  beforeEach(() => {
    mockDictation.available = true;
    mockDictation.canStart = true;
    mockDictation.error = null;
    mockDictation.isActive = false;
    mockDictation.phase = "idle";
    mockDictation.start.mockClear();
    mockDictation.stop.mockClear();
  });

  it("shows capability-gated voice input beside send", () => {
    const screen = render(
      <DictionaryConversationComposer
        conversation={conversation}
        sessionKey="lookup-1"
      />,
    );

    expect(screen.getByLabelText("Start voice input")).toHaveStyle({
      height: 34,
      width: 34,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: StyleSheet.hairlineWidth,
    });
    expect(screen.getByLabelText("Start voice input").props.hitSlop).toBe(8);
    fireEvent.press(screen.getByLabelText("Start voice input"));
    expect(mockDictation.start).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Send follow-up question")).toBeTruthy();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-conversation-composer").props.style,
      ).alignItems,
    ).toBe("center");
  });

  it("locks the draft and send action while listening", () => {
    mockDictation.canStart = false;
    mockDictation.isActive = true;
    mockDictation.phase = "listening";
    const screen = render(
      <DictionaryConversationComposer
        conversation={conversation}
        sessionKey="lookup-1"
      />,
    );

    expect(screen.getByLabelText("Ask a follow-up question")).toHaveProp(
      "editable",
      false,
    );
    expect(screen.getByLabelText("Send follow-up question")).toBeDisabled();
    fireEvent.press(screen.getByLabelText("Stop voice input"));
    expect(mockDictation.stop).toHaveBeenCalledTimes(1);
  });

  it("hides voice input when the server has no configured profile", () => {
    mockDictation.available = false;
    const screen = render(
      <DictionaryConversationComposer
        conversation={conversation}
        sessionKey="lookup-1"
      />,
    );
    expect(screen.queryByLabelText("Start voice input")).toBeNull();
  });
});
