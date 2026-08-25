import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import VoiceScreen from "./VoiceScreen";

const harness = vi.hoisted(() => ({
  panelProps: null as Record<string, any> | null,
  push: vi.fn(),
  back: vi.fn(),
  trackEvent: vi.fn(),
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    Beaker: Icon,
    BookOpen: Icon,
    ChevronLeft: Icon,
    Mic: Icon,
    Zap: Icon,
  };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: harness.push, back: harness.back }),
  useFocusEffect: (callback: () => void | (() => void)) => callback(),
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet: vi.fn(async () => ({
    items: [
      {
        id: "reading-1",
        source_type: "epub",
        title: "The Test Book",
        subtitle: "Chapter 2",
        source_id: "epub:test-book",
      },
    ],
  })),
}));

vi.mock("../../../utils/analyticsTracker", () => ({
  trackEvent: harness.trackEvent,
}));

vi.mock("../components/MobileRealtimeConversationPanel", async () => {
  const { Pressable, Text, View } = await import("react-native");
  return {
    default: (props: Record<string, any>) => {
      harness.panelProps = props;
      return (
        <View testID="mock-conversation-panel">
          <Text>{props.title}</Text>
          <Text>{props.startLabel}</Text>
          <Pressable
            testID="mock-session-start"
            onPress={() =>
              props.onSessionStarted?.("gemini-conversation-default")
            }
          />
        </View>
      );
    },
  };
});

const activityProbe = createCurrentActivityTestProbe();

function renderVoiceScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithProviders(
    <QueryClientProvider client={queryClient}>
      <VoiceScreen />
    </QueryClientProvider>,
  );
}

describe("VoiceScreen Conversation V1 migration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activityProbe.clear();
    harness.panelProps = null;
  });

  it("builds backend-neutral scenario and reading practice instructions", async () => {
    renderVoiceScreen();

    expect(screen.getByText("VOICE PRACTICE")).toBeTruthy();
    expect(screen.getAllByText("Scenario").length).toBeGreaterThan(0);
    expect(screen.getByText("Target tense")).toBeTruthy();
    expect(screen.getByText("Voice conversation")).toBeTruthy();
    expect(harness.panelProps?.initialInstruction).toContain("daily life");
    expect(harness.panelProps?.showInstruction).toBe(false);

    fireEvent.press(screen.getByText("Travel"));
    fireEvent.press(screen.getByText("Past"));
    expect(harness.panelProps?.initialInstruction).toContain("travel");
    expect(harness.panelProps?.initialInstruction).toContain("past tense");

    fireEvent.press(screen.getByText("Reading-linked"));
    await waitFor(() => expect(screen.getByText("The Test Book")).toBeTruthy());
    expect(harness.panelProps?.initialInstruction).toContain("The Test Book");
    expect(harness.panelProps?.initialInstruction).toContain("epub:test-book");
    expect(screen.getByText("Start reading practice")).toBeTruthy();
  });

  it("records one confirmed user response for duplicate final callbacks", () => {
    renderVoiceScreen();

    act(() =>
      harness.panelProps?.onTranscript?.({
        type: "transcript.done",
        transcript_id: "transcript-1",
        role: "user",
        text: "A private learner response",
      }),
    );
    act(() =>
      harness.panelProps?.onTranscript?.({
        type: "transcript.done",
        transcript_id: "transcript-1",
        role: "user",
        text: "A private learner response",
      }),
    );

    expect(
      activityProbe
        .getContext()
        .recent.filter(
          (entry) => entry.type === "voice.practice_response_recorded.v1",
        ),
    ).toHaveLength(1);
    expect(activityProbe.getContext().ongoing.primary).toMatchObject({
      domain: "voice",
      activity: "preparing_voice_practice",
    });
  });

  it("tracks a V1 session and locks the active practice context", () => {
    renderVoiceScreen();

    fireEvent.press(screen.getByTestId("mock-session-start"));
    expect(harness.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: "voice_mode_start",
        attributes: expect.objectContaining({
          protocol_version: 1,
          profile_id: "gemini-conversation-default",
        }),
      }),
    );

    act(() => harness.panelProps?.onConnectionStateChange?.("ready"));
    expect(screen.getByText("Active practice context")).toBeTruthy();
    expect(screen.queryByText("Target tense")).toBeNull();
  });
});
