import React from "react";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../../test/localDataFixture";
let business: MobileLocalFixture;
let cache: ClientReadCache;
import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders as renderNativeWithProviders } from "../../../test/renderWithProviders";
function renderWithProviders(element: React.ReactElement) {
  return renderNativeWithProviders(element, { wrapper: business.wrapper });
}
import MobileRealtimeConversationPanel, {
  updateTranscripts,
} from "./MobileRealtimeConversationPanel";

const harness = vi.hoisted(() => ({
  audioOptions: null as Record<string, any> | null,
  callbacks: null as Record<string, (...args: any[]) => void> | null,
  client: null as any,
  connectFailure: null as unknown,
  player: null as any,
  requestPermissions: vi.fn(),
  haptic: vi.fn(),
  stream: {
    start: vi.fn(),
    stop: vi.fn(),
  },
}));

vi.mock("../../../lib/mobileHaptics", async (original) => ({
  ...(await original<typeof import("../../../lib/mobileHaptics")>()),
  playMobileHaptic: harness.haptic,
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    AudioLines: Icon,
    Mic: Icon,
    MicOff: Icon,
    Pause: Icon,
    Radio: Icon,
  };
});

vi.mock("expo-audio", () => ({
  requestRecordingPermissionsAsync: harness.requestPermissions,
  useAudioStream: vi.fn((options) => {
    harness.audioOptions = options;
    return { stream: harness.stream, isStreaming: false };
  }),
}));

vi.mock("../../../services/voice/RealtimeConversationClient", () => ({
  RealtimeConversationClient: class {
    connectionState = "disconnected";
    responseId: string | null = null;
    connect = vi.fn(async () => {
      this.connectionState = "connecting";
      harness.callbacks?.onStateChange?.("connecting");
      if (harness.connectFailure) throw harness.connectFailure;
      this.connectionState = "ready";
      harness.callbacks?.onStateChange?.("ready");
      harness.callbacks?.onInputReady?.("turn-1");
      return { session_id: "session-1", profile_id: "gemini-live" };
    });
    sendAudio = vi.fn();
    interrupt = vi.fn();
    close = vi.fn(async () => undefined);
    disconnect = vi.fn();

    constructor(callbacks: Record<string, (...args: any[]) => void>) {
      harness.callbacks = callbacks;
      harness.client = this;
    }
  },
}));

vi.mock("../../../services/voice/createVoiceLabAudioSession", () => ({
  VOICE_LAB_AUDIO_ENGINES: [
    {
      id: "expo-wav",
      label: "Compatible playback",
      detail: "stable",
    },
    {
      id: "rnaa-pcm",
      label: "Low-delay playback",
      detail: "experimental",
    },
  ],
  createVoiceLabAudioSession: vi.fn(() => {
    const clearOutput = vi.fn();
    harness.player = {
      prepare: vi.fn(async () => undefined),
      startCapture: vi.fn(async () => undefined),
      enqueueOutput: vi.fn(),
      finishOutput: vi.fn(),
      clearOutput,
      stop: clearOutput,
      close: vi.fn(async () => undefined),
    };
    return harness.player;
  }),
}));

describe("MobileRealtimeConversationPanel", () => {
  afterEach(async () => {
    await cleanupAsync();
    business.dispose();
    cache.dispose();
    vi.restoreAllMocks();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(createCacheScope("https://voice.test", "voice-account"));
    business = await createMobileLocalFixture(cache);
    vi.spyOn(authService, "captureLocalAdmissionGuard").mockImplementation(
      () => {
        const admission = cache.getAdmission();
        return () => cache.getAdmission() === admission;
      },
    );
    harness.audioOptions = null;
    harness.callbacks = null;
    harness.client = null;
    harness.connectFailure = null;
    harness.player = null;
    harness.requestPermissions.mockResolvedValue({ granted: true });
  });

  it("captures canonical PCM, renders transcripts, and supports barge-in", async () => {
    renderWithProviders(<MobileRealtimeConversationPanel />);

    fireEvent.press(screen.getByTestId("conversation-start"));
    await waitFor(() => expect(screen.getByText("Stop session")).toBeTruthy());
    expect(harness.player.prepare).toHaveBeenCalledTimes(1);
    expect(harness.client.connect).toHaveBeenCalledWith({
      systemInstruction: expect.stringContaining("English conversation coach"),
    });
    expect(harness.stream.start).toHaveBeenCalledTimes(1);
    expect(harness.haptic).not.toHaveBeenCalled();

    const microphonePcm = new Uint8Array([1, 0, 2, 0]).buffer;
    act(() => {
      harness.audioOptions?.onBuffer?.({
        data: microphonePcm,
        sampleRate: 16_000,
        channels: 1,
        timestamp: 0,
      });
    });
    expect(harness.client.sendAudio).toHaveBeenCalledWith(
      expect.objectContaining({ byteLength: 4 }),
    );

    act(() => {
      harness.callbacks?.onTranscript?.({
        type: "transcript.delta",
        transcript_id: "tx-1",
        turn_id: "turn-1",
        role: "assistant",
        text: "Hello ",
      });
      harness.callbacks?.onTranscript?.({
        type: "transcript.done",
        transcript_id: "tx-1",
        turn_id: "turn-1",
        role: "assistant",
        text: "Hello there.",
        status: "final",
      });
      harness.client.responseId = "response-1";
      harness.callbacks?.onResponseStarted?.("response-1", "turn-1");
    });
    expect(screen.getByText("Hello there.")).toBeTruthy();

    fireEvent.press(screen.getByTestId("conversation-interrupt"));
    expect(harness.client.interrupt).toHaveBeenCalledTimes(1);
    expect(harness.player.stop).toHaveBeenCalled();

    fireEvent.press(screen.getByTestId("conversation-stop"));
    await waitFor(() => expect(harness.client.close).toHaveBeenCalledTimes(1));
    expect(harness.stream.stop).toHaveBeenCalled();
    expect(harness.player.close).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(harness.haptic).toHaveBeenCalledExactlyOnceWith(
        "confirm",
        expect.any(Function),
      ),
    );
  });

  it("shows safe recovery copy when a connection fails", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    harness.connectFailure = new Error(
      "WebSocket wss://private.example/voice?token=secret failed",
    );

    renderWithProviders(<MobileRealtimeConversationPanel />);
    fireEvent.press(screen.getByTestId("conversation-start"));

    expect(
      await screen.findByText(
        "We couldn't start the conversation. Check your connection and try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/private\.example/)).toBeNull();
    expect(screen.getByTestId("conversation-start")).toBeTruthy();
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain("secret");
    consoleWarn.mockRestore();
  });

  it("closes the real session owner and offers retry when native capture has no input", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    harness.stream.start.mockRejectedValueOnce(
      new Error("Native tap failed at private-device-path?token=secret"),
    );
    renderWithProviders(<MobileRealtimeConversationPanel />);
    fireEvent.press(screen.getByTestId("conversation-start"));
    expect(
      await screen.findByText(
        "We couldn't check microphone access. Try again or check device settings.",
      ),
    ).toBeTruthy();
    expect(harness.client.disconnect).toHaveBeenCalledOnce();
    expect(harness.player.close).toHaveBeenCalledOnce();
    expect(screen.queryByText("LISTENING")).toBeNull();
    expect(screen.queryByText(/private-device-path/)).toBeNull();
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain("secret");
    fireEvent.press(screen.getByTestId("conversation-start"));
    await waitFor(() => expect(screen.getByText("Stop session")).toBeTruthy());
    expect(harness.stream.start).toHaveBeenCalledTimes(2);
    consoleWarn.mockRestore();
  });

  it("offers device settings when microphone access is denied", async () => {
    const openSettings = vi
      .spyOn(Linking, "openSettings")
      .mockResolvedValue(undefined);
    harness.requestPermissions.mockResolvedValueOnce({ granted: false });

    renderWithProviders(<MobileRealtimeConversationPanel />);
    fireEvent.press(screen.getByTestId("conversation-start"));

    expect(
      await screen.findByText(
        "Microphone access is off. Enable it in device settings, then try again.",
      ),
    ).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Open settings"));
    expect(openSettings).toHaveBeenCalledOnce();
    openSettings.mockRestore();
  });

  it("does not expose a raw conversation stream error", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderWithProviders(<MobileRealtimeConversationPanel />);
    fireEvent.press(screen.getByTestId("conversation-start"));
    await waitFor(() => expect(screen.getByText("Stop session")).toBeTruthy());

    act(() => {
      harness.callbacks?.onError?.({
        type: "error",
        code: "provider_failed",
        message: "GET https://private.example?token=secret failed",
        retryable: true,
      });
    });

    expect(
      screen.getByText(
        "The conversation stopped unexpectedly. Stop the session and try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/private\.example/)).toBeNull();
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain("secret");
    consoleWarn.mockRestore();
  });

  it("replaces transcript deltas with the authoritative final text", () => {
    const delta = {
      type: "transcript.delta" as const,
      transcript_id: "tx-1",
      turn_id: "turn-1",
      role: "user" as const,
      text: "Good ",
    };
    const final = {
      ...delta,
      type: "transcript.done" as const,
      text: "Good morning.",
      status: "final" as const,
    };
    expect(updateTranscripts(updateTranscripts([], delta), final)).toEqual([
      {
        id: "tx-1",
        role: "user",
        text: "Good morning.",
        final: true,
      },
    ]);
  });
});
