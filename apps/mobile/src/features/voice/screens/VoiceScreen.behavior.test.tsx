import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../../test/localDataFixture";
let cache: ClientReadCache;
let business: MobileLocalFixture;
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import {
  act,
  cleanupAsync,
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

vi.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authFetch: vi.fn(async (path: string) =>
    Response.json(
      path.includes("continue")
        ? {
            items: [
              {
                id: "reading-1",
                source_type: "epub",
                content_id: "test-book",
                title: "The Test Book",
                subtitle: "Chapter 2",
                source_id: "epub:test-book",
                mode: "reading",
                path: "/reading?source_id=epub%3Atest-book",
              },
            ],
          }
        : {
            collections: Object.fromEntries(
              ["reading", "podcast", "audiobook", "visual-reading"].map(
                (key) => [key, { count: 0, previews: [] }],
              ),
            ),
          },
    ),
  ),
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
  return renderWithProviders(<VoiceScreen />, { wrapper: business.wrapper });
}

describe("VoiceScreen Conversation V1 migration", () => {
  afterEach(async () => {
    await cleanupAsync();
    business.dispose();
    cache.dispose();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(createCacheScope("https://voice.test", "voice-account"));
    business = await createMobileLocalFixture(cache);
    business.runtime.setAvailable(true);
    activityProbe.clear();
    harness.panelProps = null;
  });

  it("builds backend-neutral scenario and reading practice instructions", async () => {
    renderVoiceScreen();

    expect(screen.getByText("Voice Practice")).toBeTruthy();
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
