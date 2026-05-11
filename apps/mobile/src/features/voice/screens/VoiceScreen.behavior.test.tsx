import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import VoiceScreen from "./VoiceScreen";

const voiceMocks = vi.hoisted(() => {
  let listener: ((event: { type: string; payload?: any }) => void) | null = null;
  const unsubscribe = vi.fn();
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    startRecording: vi.fn(),
    stopRecordingAndSend: vi.fn(),
    unsubscribe,
    on: vi.fn((callback) => {
      listener = callback;
      return unsubscribe;
    }),
    emit(event: { type: string; payload?: any }) {
      listener?.(event);
    },
    reset() {
      listener = null;
      unsubscribe.mockReset();
    },
  };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { items: [] }, isLoading: false }),
}));

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: () => ({ voiceId: "Puck" }),
}));

vi.mock("lucide-react-native", async () => {
  const React = await import("react");
  const { View } = await import("react-native");
  const Icon = (props: Record<string, unknown>) =>
    React.createElement(View, props);
  return {
    Beaker: Icon,
    BookOpen: Icon,
    MessageSquare: Icon,
    Mic: Icon,
    Volume2: Icon,
    X: Icon,
    Zap: Icon,
  };
});

vi.mock("../../../services/voice/MobileVoiceClient", () => ({
  mobileVoiceClient: voiceMocks,
}));

vi.mock("../../../utils/analyticsTracker", () => ({
  trackEvent: vi.fn(),
}));

describe("VoiceScreen behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    voiceMocks.reset();
  });

  it("appends transcript events, updates status events, and disconnects on unmount", () => {
    const rendered = renderWithProviders(<VoiceScreen />);

    act(() => {
      voiceMocks.emit({ type: "status", payload: "ready" });
      voiceMocks.emit({
        type: "transcript",
        payload: { text: "Hello from the learner", isUser: true },
      });
      voiceMocks.emit({ type: "audio_start" });
    });

    expect(screen.getByText("Hello from the learner")).toBeTruthy();
    expect(screen.getByText("speaking")).toBeTruthy();

    act(() => {
      voiceMocks.emit({ type: "audio_end" });
    });

    expect(screen.getByText("ready")).toBeTruthy();

    rendered.unmount();

    expect(voiceMocks.unsubscribe).toHaveBeenCalledTimes(1);
    expect(voiceMocks.disconnect).toHaveBeenCalledTimes(1);
  });
});
