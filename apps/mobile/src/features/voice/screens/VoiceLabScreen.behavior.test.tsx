import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { authFetch } from "@noquitlingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import { createMobileAudioRecorder } from "../../../utils/mobileAudio";
import { playAuthenticatedTts } from "../../../utils/ttsAudio";
import { showNativeAlert } from "../../../components/ui/nativeDialog";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import VoiceLabScreen from "./VoiceLabScreen";

const harness = vi.hoisted(() => ({
  back: vi.fn(),
  interactiveProps: null as Record<string, any> | null,
  conversationProps: null as Record<string, any> | null,
  fileUris: [] as string[],
  recorder: {
    uri: "file:///voice-lab.m4a",
    prepareToRecordAsync: vi.fn(async () => undefined),
    record: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
  },
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    Beaker: Icon,
    Bot: Icon,
    ChevronLeft: Icon,
    Cloud: Icon,
    Globe2: Icon,
    Info: Icon,
    Mic: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Send: Icon,
    Volume2: Icon,
    Zap: Icon,
  };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({ back: harness.back }),
}));

vi.mock("expo-file-system", () => ({
  File: class ExpoFileMock {
    readonly exists = true;
    readonly name: string;
    readonly type = "audio/mp4";
    readonly uri: string;

    constructor(uri: string) {
      this.uri = uri;
      this.name = uri.split("/").pop() || "voice-lab.m4a";
      harness.fileUris.push(uri);
    }

    async bytes() {
      return new Uint8Array([0, 1, 2]);
    }
  },
}));

vi.mock("expo-audio", () => ({
  requestRecordingPermissionsAsync: vi.fn(async () => ({ granted: true })),
  setAudioModeAsync: vi.fn(async () => undefined),
}));

vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(async () => ({
    google: {
      voices: [{ id: "google-voice", name: "Google voice" }],
      models: ["google-model"],
    },
    deepgram: {
      voices: [{ id: "deepgram-voice", name: "Deepgram voice" }],
      models: ["deepgram-model"],
    },
    elevenlabs: {
      voices: [{ id: "eleven-voice", name: "ElevenLabs voice" }],
      models: ["eleven-model"],
    },
    dashscope: {
      voices: [{ id: "dashscope-voice", name: "Dashscope voice" }],
      models: ["dashscope-model"],
    },
  })),
  authFetch: vi.fn(),
  authService: { getAccessToken: vi.fn(async () => "token") },
}));

vi.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({}),
}));

vi.mock("@noquitlingo/shared", async () => ({
  ...(await import("@noquitlingo/shared/feedback")),
  useCacheAdmission: () => ({ scope: "voice-lab-test", epoch: 1 }),
  createBackendResolver: vi.fn(() => ({
    resolveWsUrl: (path: string) => `ws://localhost:8000${path}`,
  })),
}));

vi.mock("../../../lib/platform-init", () => ({
  getApiBaseUrl: () => "http://localhost:8000",
}));

vi.mock("../../../utils/mobileAudio", () => ({
  MOBILE_VOICE_RECORDING_OPTIONS: {},
  createMobileAudioRecorder: vi.fn(() => harness.recorder),
}));

vi.mock("../../../utils/ttsAudio", () => ({
  playAuthenticatedTts: vi.fn(async () => ({ id: "player" })),
  stopTtsPlayback: vi.fn(async () => undefined),
}));

vi.mock("../../../components/ui/nativeNotice", () => ({
  showNativeNotice: vi.fn(),
}));

vi.mock("../../../components/ui/nativeDialog", () => ({
  showNativeAlert: vi.fn(),
}));

vi.mock("../components/MobileInteractiveTTSPanel", async () => {
  const { Text, View } = await import("react-native");
  return {
    default: (props: Record<string, any>) => {
      harness.interactiveProps = props;
      return (
        <View testID="mock-interactive-panel">
          <Text>Interactive TTS mock</Text>
        </View>
      );
    },
  };
});

vi.mock("../components/MobileRealtimeConversationPanel", async () => {
  const { Pressable, Text, View } = await import("react-native");
  return {
    default: (props: Record<string, any>) => {
      harness.conversationProps = props;
      return (
        <View testID="mock-conversation-panel">
          <Text>Conversation mock</Text>
          <Pressable
            testID="mock-conversation-ready"
            onPress={() => props.onConnectionStateChange?.("ready")}
          />
        </View>
      );
    },
  };
});

function renderVoiceLab() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithProviders(
    <QueryClientProvider client={queryClient}>
      <VoiceLabScreen />
    </QueryClientProvider>,
  );
}

describe("VoiceLabScreen Web-aligned hierarchy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authFetch).mockReset();
    harness.interactiveProps = null;
    harness.conversationProps = null;
    harness.fileUris.length = 0;
  });

  it("uses the same primary vendor tabs and section ordering as Web", () => {
    renderVoiceLab();

    expect(screen.getByText("Voice Service Lab")).toBeTruthy();
    expect(screen.getAllByText("Conversation Flow")).toHaveLength(2);
    expect(screen.getAllByText("Google Gemini").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Deepgram").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ElevenLabs").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Dashscope").length).toBeGreaterThan(0);

    expect(screen.getByTestId("voice-lab-conversation-loop")).toBeTruthy();
    expect(screen.getByText("Interactive Speech")).toBeTruthy();
    expect(screen.getByText("Generate Speech")).toBeTruthy();
    expect(screen.getByTestId("mock-interactive-panel")).toBeTruthy();
    expect(screen.queryByTestId("mock-conversation-panel")).toBeNull();
  });

  it("maps provider tabs to their Web-equivalent diagnostic sections", async () => {
    renderVoiceLab();

    fireEvent.press(screen.getByTestId("voice-lab-tab-google"));
    expect(screen.getByText("Transcribe Recorded Speech")).toBeTruthy();
    expect(screen.getByText("Live Conversation")).toBeTruthy();
    expect(screen.getByTestId("mock-conversation-panel")).toBeTruthy();

    fireEvent.press(screen.getByTestId("voice-lab-tab-deepgram"));
    expect(screen.getByText("🎙️ Live Transcription")).toBeTruthy();
    expect(screen.getByText("🤖 Live Conversation")).toBeTruthy();
    expect(screen.getByText("🛠️ More Tools")).toBeTruthy();
    expect(screen.getByText("Real-time Transcription")).toBeTruthy();
    expect(screen.getByTestId("voice-lab-connectivity-check")).toBeTruthy();

    fireEvent.press(screen.getByTestId("voice-lab-deepgram-tools"));
    expect(screen.getByText("Additional Speech Tools")).toBeTruthy();
    expect(screen.getByText("Streaming Speech")).toBeTruthy();
    expect(screen.getByTestId("mock-interactive-panel")).toBeTruthy();

    fireEvent.press(screen.getByTestId("voice-lab-deepgram-agent"));
    expect(screen.getByText("Live Voice Conversation")).toBeTruthy();
    expect(
      screen.getByText(/combines Deepgram transcription with the shared/),
    ).toBeTruthy();

    fireEvent.press(screen.getByTestId("voice-lab-tab-elevenlabs"));
    expect(screen.getByText("Live Voice Conversation")).toBeTruthy();
    expect(screen.getByText("Live Transcription")).toBeTruthy();
    expect(screen.getByText("Transcribe Recording (Scribe v1)")).toBeTruthy();

    fireEvent.press(screen.getByTestId("voice-lab-tab-dashscope"));
    expect(screen.getByText("Transcribe Recording (Qwen3)")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText(/uses the Qwen3 voice models/)).toBeTruthy(),
    );
  });

  it("shows a speech quota denial inline and permits another intentional request", async () => {
    vi.mocked(playAuthenticatedTts).mockRejectedValueOnce(
      Object.assign(new Error("AI unavailable"), {
        code: "usage.quota_exhausted",
        status: 429,
      }),
    );
    renderVoiceLab();
    fireEvent.press(screen.getByText("Generate and play audio"));
    await waitFor(() =>
      expect(
        screen.getByText(
          "There isn\u0027t enough allowance to complete this action.",
        ),
      ).toBeTruthy(),
    );
    expect(showNativeAlert).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Generate and play audio"));
    await waitFor(() => expect(playAuthenticatedTts).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("voice-lab-tts-validation")).toBeNull();
  });

  it("reports a recorded transcription denial with one notice and keeps the recording", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "usage.quota_exhausted" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      }),
    );
    renderVoiceLab();
    fireEvent.press(screen.getByTestId("voice-lab-tab-google"));
    fireEvent.press(screen.getByText("Start microphone"));
    await waitFor(() =>
      expect(createMobileAudioRecorder).toHaveBeenCalledTimes(1),
    );
    fireEvent.press(screen.getByText("Stop recording"));
    await waitFor(() => expect(screen.getByText("Record again")).toBeTruthy());
    fireEvent.press(screen.getByText("Transcribe"));
    await waitFor(() =>
      expect(showNativeNotice).toHaveBeenCalledWith(
        expect.objectContaining({
          message: { id: "errors:usage.quotaExhausted" },
          tone: "warning",
        }),
      ),
    );
    expect(showNativeAlert).not.toHaveBeenCalled();
    expect(screen.getByText("Record again")).toBeTruthy();
    expect(screen.getByText("Transcribe")).toBeTruthy();
  });

  it("runs captured speech through the complete conversation flow", async () => {
    vi.mocked(authFetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ text: "Hello from the learner." }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ text: "Hello! What would you like to practice?" }),
      } as Response);

    renderVoiceLab();

    fireEvent.press(screen.getByTestId("voice-lab-loop-record"));
    await waitFor(() =>
      expect(createMobileAudioRecorder).toHaveBeenCalledTimes(1),
    );
    fireEvent.press(screen.getByTestId("voice-lab-loop-record"));
    await waitFor(() => expect(harness.recorder.stop).toHaveBeenCalled());

    fireEvent.press(screen.getByTestId("voice-lab-loop-run"));

    await waitFor(() =>
      expect(screen.getByText("Hello from the learner.")).toBeTruthy(),
    );
    await waitFor(() =>
      expect(
        screen.getByText("Hello! What would you like to practice?"),
      ).toBeTruthy(),
    );
    expect(authFetch).toHaveBeenNthCalledWith(
      1,
      "/api/voice-lab/stt",
      expect.objectContaining({ method: "POST" }),
    );
    expect(harness.fileUris).toEqual(["file:///voice-lab.m4a"]);
    expect(authFetch).toHaveBeenNthCalledWith(
      2,
      "/api/voice-lab/llm",
      expect.objectContaining({ method: "POST" }),
    );
    expect(playAuthenticatedTts).toHaveBeenCalledWith(
      "Hello! What would you like to practice?",
      null,
      {},
      expect.any(AbortSignal),
    );
  });

  it("locks provider tabs while realtime audio owns the session", () => {
    renderVoiceLab();

    fireEvent.press(screen.getByTestId("voice-lab-tab-google"));
    fireEvent.press(screen.getByTestId("mock-conversation-ready"));
    fireEvent.press(screen.getByTestId("voice-lab-tab-deepgram"));

    expect(screen.getByText("Live Conversation")).toBeTruthy();
    expect(screen.getByText(/Voice service tabs stay locked/)).toBeTruthy();
    expect(screen.queryByText("Streaming Speech")).toBeNull();
  });
});
