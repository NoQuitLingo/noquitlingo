import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import MobileInteractiveTTSPanel, {
  chunkText,
} from "./MobileInteractiveTTSPanel";

const harness = vi.hoisted(() => ({
  callbacks: null as Record<string, (...args: any[]) => void> | null,
  client: null as any,
  player: null as any,
  playerCallbacks: null as Record<string, (...args: any[]) => void> | null,
  selectedEngine: null as string | null,
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return { Pause: Icon, Play: Icon, Radio: Icon, Unplug: Icon };
});

vi.mock("../../../services/voice/InteractiveTTSClient", () => ({
  fetchInteractiveTTSProfiles: vi.fn(async () => ({
    protocol_version: 1,
    default_profile_id: "flux",
    profiles: [
      {
        id: "flux",
        display_name: "Deepgram Flux",
        locale: "en-US",
        voice_display_name: "Haley",
      },
    ],
    audio: { encoding: "pcm_s16le", sample_rate_hz: 24_000, channels: 1 },
  })),
  InteractiveTTSClient: class {
    currentUtteranceId: string | null = null;
    connect = vi.fn(async () => {
      harness.callbacks?.onStateChange?.("connecting");
      harness.callbacks?.onStateChange?.("ready");
      return { session_id: "session-1", profile_id: "flux" };
    });
    startUtterance = vi.fn(() => {
      this.currentUtteranceId = "utt-1";
      return "utt-1";
    });
    appendText = vi.fn();
    endText = vi.fn();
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
      detail: "stable · uses temporary audio files",
    },
    {
      id: "rnaa-pcm",
      label: "Low-delay playback",
      detail: "experimental · plays audio directly",
    },
  ],
  createVoiceLabAudioSession: vi.fn(
    (engine: string, callbacks: Record<string, (...args: any[]) => void>) => {
      harness.selectedEngine = engine;
      harness.playerCallbacks = callbacks;
      harness.player = {
        prepare: vi.fn(async () => undefined),
        startCapture: vi.fn(async () => undefined),
        enqueueOutput: vi.fn(),
        finishOutput: vi.fn(),
        clearOutput: vi.fn(),
        close: vi.fn(async () => undefined),
      };
      return harness.player;
    },
  ),
}));

describe("MobileInteractiveTTSPanel", () => {
  beforeEach(() => {
    harness.callbacks = null;
    harness.client = null;
    harness.player = null;
    harness.playerCallbacks = null;
    harness.selectedEngine = null;
  });

  it("connects, incrementally sends text, interrupts, and stays reusable", async () => {
    renderWithProviders(<MobileInteractiveTTSPanel />);

    await waitFor(() => expect(screen.getByText("Deepgram Flux")).toBeTruthy());
    fireEvent.press(screen.getByTestId("interactive-tts-engine-rnaa-pcm"));
    fireEvent.press(screen.getByTestId("interactive-tts-connect"));
    await waitFor(() => expect(screen.getByText("Disconnect")).toBeTruthy());
    expect(harness.selectedEngine).toBe("rnaa-pcm");
    expect(harness.client.connect).toHaveBeenCalledWith("flux");
    expect(harness.player.prepare).toHaveBeenCalledTimes(1);

    fireEvent.changeText(screen.getByLabelText("Text to speak"), "Hello world");
    fireEvent.press(screen.getByTestId("interactive-tts-stream"));
    await waitFor(() =>
      expect(harness.client.endText).toHaveBeenCalledWith("utt-1"),
    );
    expect(harness.client.appendText).toHaveBeenCalledWith(
      "utt-1",
      "Hello world",
    );

    harness.callbacks?.onAudioChunk?.(new Uint8Array([1, 0]).buffer, "utt-1");
    expect(harness.player.enqueueOutput).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("interactive-tts-interrupt"));
    expect(harness.client.interrupt).toHaveBeenCalledWith("mobile_voice_lab");

    harness.callbacks?.onUtteranceDone?.({
      type: "utterance.done",
      utterance_id: "utt-1",
      status: "completed",
    });
    expect(harness.player.finishOutput).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.getByText(
          "Speech complete. The connection is ready for more text.",
        ),
      ).toBeTruthy(),
    );
  });

  it("chunks complete words for incremental synthesis", () => {
    expect(chunkText("one two three four five", 2)).toEqual([
      "one two ",
      "three four ",
      "five",
    ]);
  });
});
