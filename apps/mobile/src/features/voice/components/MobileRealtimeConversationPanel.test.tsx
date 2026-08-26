import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import MobileRealtimeConversationPanel, {
  updateTranscripts,
} from "./MobileRealtimeConversationPanel";

const harness = vi.hoisted(() => ({
  audioOptions: null as Record<string, any> | null,
  callbacks: null as Record<string, (...args: any[]) => void> | null,
  client: null as any,
  player: null as any,
  stream: {
    start: vi.fn(),
    stop: vi.fn(),
  },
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
  requestRecordingPermissionsAsync: vi.fn(async () => ({ granted: true })),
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
    { id: "expo-wav", label: "Expo WAV", detail: "working baseline" },
    { id: "rnaa-pcm", label: "RNAA PCM", detail: "experimental" },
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
  beforeEach(() => {
    vi.clearAllMocks();
    harness.audioOptions = null;
    harness.callbacks = null;
    harness.client = null;
    harness.player = null;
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
