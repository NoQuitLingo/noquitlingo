// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type {
  InteractiveTTSClient,
  InteractiveTTSClientCallbacks,
  InteractiveTTSProfileCatalog,
} from "../../api/interactive-tts";
import type { InteractivePcmPlayer } from "../../api/interactive-tts-audio";
import InteractiveTTSPanel from "./InteractiveTTSPanel";

const catalog: InteractiveTTSProfileCatalog = {
  protocol_version: 1,
  default_profile_id: "profile-1",
  profiles: [
    {
      id: "profile-1",
      display_name: "Interactive Tutor",
      locale: "en-US",
      voice_display_name: "Warm voice",
    },
  ],
  audio: {
    encoding: "pcm_s16le",
    sample_rate_hz: 24000,
    channels: 1,
  },
};

function createHarness() {
  let callbacks: InteractiveTTSClientCallbacks = {};
  const events: string[] = [];
  const player: InteractivePcmPlayer = {
    resume: vi.fn(async () => {}),
    enqueue: vi.fn(),
    stop: vi.fn(() => events.push("stop")),
    close: vi.fn(async () => {}),
  };
  const client = {
    connect: vi.fn(async () => ({
      type: "session.ready",
      session_id: "tts_s_1",
      profile_id: "profile-1",
      audio: catalog.audio,
    })),
    startUtterance: vi.fn(() => "11111111-1111-4111-8111-111111111111"),
    appendText: vi.fn(),
    endText: vi.fn(),
    interrupt: vi.fn(() => {
      callbacks.onPlaybackReset?.();
      events.push("interrupt");
    }),
    close: vi.fn(async () => {}),
    disconnect: vi.fn(),
  };
  return {
    client,
    player,
    events,
    createClient: (nextCallbacks: InteractiveTTSClientCallbacks) => {
      callbacks = nextCallbacks;
      return client as unknown as InteractiveTTSClient;
    },
    getCallbacks: () => callbacks,
  };
}

describe("InteractiveTTSPanel behavior", () => {
  it("connects through an allowed profile and sends text in multiple chunks", async () => {
    const user = userEvent.setup();
    const harness = createHarness();
    render(
      <InteractiveTTSPanel
        loadProfiles={async () => catalog}
        createClient={harness.createClient}
        createPlayer={() => harness.player}
        chunkDelayMs={0}
      />,
    );

    await screen.findByText("Ready to connect.");
    await user.click(
      screen.getByRole("button", { name: "Connect Interactive TTS" }),
    );
    await screen.findByText("Connected. Text can now stream incrementally.");
    const input = screen.getByRole("textbox", { name: "Speakable text" });
    const originalText = (input as HTMLTextAreaElement).value.trim();

    await user.click(screen.getByRole("button", { name: "Stream & Speak" }));
    await waitFor(() =>
      expect(harness.client.endText).toHaveBeenCalledTimes(1),
    );

    expect(harness.client.connect).toHaveBeenCalledWith("profile-1");
    expect(harness.client.startUtterance).toHaveBeenCalledWith("en-US");
    expect(harness.client.appendText.mock.calls.length).toBeGreaterThan(1);
    expect(
      harness.client.appendText.mock.calls.map((call) => call[1]).join(""),
    ).toBe(originalText);

    const audio = new Uint8Array([1, 0, 2, 0]).buffer;
    act(() => harness.getCallbacks().onAudioChunk?.(audio, "utterance-1"));
    expect(harness.player.enqueue).toHaveBeenCalledWith(audio);
    await screen.findByText("PCM bytes: 4");

    act(() =>
      harness.getCallbacks().onUtteranceDone?.({
        type: "utterance.done",
        utterance_id: "11111111-1111-4111-8111-111111111111",
        status: "completed",
      }),
    );
    await screen.findByText("Utterance completed.");
  });

  it("stops local playback before forwarding an interrupt", async () => {
    const user = userEvent.setup();
    const harness = createHarness();
    render(
      <InteractiveTTSPanel
        loadProfiles={async () => catalog}
        createClient={harness.createClient}
        createPlayer={() => harness.player}
        chunkDelayMs={100}
      />,
    );

    await screen.findByText("Ready to connect.");
    await user.click(
      screen.getByRole("button", { name: "Connect Interactive TTS" }),
    );
    await screen.findByText("Connected. Text can now stream incrementally.");
    await user.click(screen.getByRole("button", { name: "Stream & Speak" }));
    await waitFor(() => expect(harness.client.appendText).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "Interrupt" }));

    expect(harness.client.interrupt).toHaveBeenCalledWith(
      "voice_lab_interrupt",
    );
    expect(harness.events.slice(0, 2)).toEqual(["stop", "interrupt"]);
    expect(screen.getByText(/Playback stopped/)).toBeInTheDocument();
  });

  it("disconnects cleanly when incremental text streaming fails", async () => {
    const user = userEvent.setup();
    const harness = createHarness();
    harness.client.appendText.mockImplementation(() => {
      throw new Error("socket closed");
    });
    render(
      <InteractiveTTSPanel
        loadProfiles={async () => catalog}
        createClient={harness.createClient}
        createPlayer={() => harness.player}
        chunkDelayMs={0}
      />,
    );

    await screen.findByText("Ready to connect.");
    await user.click(
      screen.getByRole("button", { name: "Connect Interactive TTS" }),
    );
    await screen.findByText("Connected. Text can now stream incrementally.");
    await user.click(screen.getByRole("button", { name: "Stream & Speak" }));

    expect(
      await screen.findByText(
        "Utterance failed; the session was disconnected.",
      ),
    ).toBeInTheDocument();
    expect(harness.client.disconnect).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Connect Interactive TTS" }),
    ).toBeEnabled();
  });

  it("shows the disabled state when no profiles are authorized", async () => {
    render(
      <InteractiveTTSPanel
        loadProfiles={async () => ({
          ...catalog,
          default_profile_id: null,
          profiles: [],
        })}
      />,
    );

    expect(
      await screen.findByText("Interactive TTS is disabled on this backend."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Connect Interactive TTS" }),
    ).toBeDisabled();
  });
});
