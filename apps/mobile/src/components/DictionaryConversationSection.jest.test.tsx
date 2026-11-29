import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import type { ContextualLookupConversationViewModel } from "@lumoralingo/shared";
import { Pressable, StyleSheet } from "react-native";
import { cssInterop } from "nativewind";

import { DictionaryConversationComposer } from "./DictionaryConversationSection";
import { NativeNoticeCard } from "./ui/NativeNoticeHost";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "./ui/nativeNotice";

const mockDictation = {
  available: true,
  canStart: true,
  error: null as string | null,
  isActive: false,
  phase: "idle" as "idle" | "connecting" | "listening" | "finalizing" | "error",
  start: jest.fn(async () => undefined),
  stop: jest.fn(async () => undefined),
};

let mockChangeDictation: (text: string) => void;
jest.mock("../features/contextualLookup/useLookupDictation", () => ({
  useLookupDictation: ({ onChange }: { onChange: (text: string) => void }) => {
    mockChangeDictation = onChange;
    return mockDictation;
  },
}));

jest.mock("lucide-react-native", () => ({
  AlertTriangle: () => null,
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
    resetNativeNoticesForTests();
    mockDictation.available = true;
    mockDictation.canStart = true;
    mockDictation.error = null;
    mockDictation.isActive = false;
    mockDictation.phase = "idle";
    mockDictation.start.mockClear();
    mockDictation.stop.mockClear();
    jest.mocked(conversation.actions.submit).mockClear();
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
    expect(screen.queryByText("Listening… Tap stop when finished.")).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
    fireEvent.press(screen.getByLabelText("Stop voice input"));
    expect(mockDictation.stop).toHaveBeenCalledTimes(1);
  });

  it("leaves dictated text editable and submits only after an explicit Send", () => {
    const screen = render(
      <DictionaryConversationComposer
        conversation={conversation}
        sessionKey="lookup-1"
      />,
    );
    fireEvent.press(screen.getByLabelText("Start voice input"));
    act(() => mockChangeDictation("Why is this phrase used here?"));

    const input = screen.getByLabelText("Ask a follow-up question");
    expect(input).toHaveDisplayValue("Why is this phrase used here?");
    expect(input).toHaveProp("editable", true);
    expect(conversation.actions.submit).not.toHaveBeenCalled();
    fireEvent.changeText(input, "Could you give another example?");
    fireEvent.press(screen.getByLabelText("Send follow-up question"));
    expect(conversation.actions.submit).toHaveBeenCalledWith(
      "Could you give another example?",
    );
    expect(input).toHaveDisplayValue("");
  });

  it("shows an icon-free backend voice failure notice and keeps the draft", () => {
    const props = { conversation, sessionKey: "lookup-1" };
    const screen = render(<DictionaryConversationComposer {...props} />);
    fireEvent.changeText(
      screen.getByLabelText("Ask a follow-up question"),
      "Keep this question",
    );
    mockDictation.phase = "error";
    mockDictation.error = "Voice input is temporarily unavailable. Try again.";
    screen.rerender(
      <DictionaryConversationComposer
        {...props}
        conversation={{ ...conversation }}
      />,
    );

    expect(screen.queryByText(mockDictation.error)).toBeNull();
    const notice = getActiveNativeNotice();
    if (!notice)
      throw new Error("Voice input failure did not enqueue a notice");
    const feedback = render(<NativeNoticeCard notice={notice} />);
    expect(feedback.getByText(mockDictation.error)).toBeVisible();
    expect(feedback.queryByTestId("native-notice-indicator")).toBeNull();
    expect(
      screen.getByLabelText("Ask a follow-up question"),
    ).toHaveDisplayValue("Keep this question");
  });

  it("hides voice input when the backend capability is unavailable", () => {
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
