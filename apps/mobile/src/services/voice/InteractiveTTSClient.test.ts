import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-crypto", () => ({ randomUUID: vi.fn(() => "utt-1") }));

import { InteractiveTTSClient } from "./InteractiveTTSClient";

class FakeWebSocket {
  readyState = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
  });

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  message(data: unknown): void {
    this.onmessage?.({ data });
  }
}

const sessionReady = {
  type: "session.ready",
  session_id: "session-1",
  profile_id: "deepgram-flux",
  audio: {
    encoding: "pcm_s16le",
    sample_rate_hz: 24_000,
    channels: 1,
  },
};

describe("InteractiveTTSClient", () => {
  let socket: FakeWebSocket;

  beforeEach(() => {
    socket = new FakeWebSocket();
  });

  it("streams protocol V1 text and canonical audio", async () => {
    const onAudioChunk = vi.fn();
    const onPlaybackReset = vi.fn();
    const onDone = vi.fn();
    const client = new InteractiveTTSClient(
      {
        onAudioChunk,
        onPlaybackReset,
        onUtteranceDone: onDone,
      },
      {
        resolveUrl: vi.fn(async () => "wss://voice.test/interactive?token=x"),
        createWebSocket: () => socket as unknown as WebSocket,
        createUtteranceId: () => "utt-1",
      },
    );

    const connecting = client.connect("deepgram-flux");
    await Promise.resolve();
    socket.open();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
      type: "session.start",
      protocol_version: 1,
      profile_id: "deepgram-flux",
    });

    socket.message(JSON.stringify(sessionReady));
    await expect(connecting).resolves.toMatchObject({
      session_id: "session-1",
    });

    const utteranceId = client.startUtterance("en-US");
    client.appendText(utteranceId, "Hello ");
    client.appendText(utteranceId, "world.");
    client.endText(utteranceId);
    expect(
      socket.send.mock.calls.slice(1).map(([value]) => JSON.parse(value)),
    ).toEqual([
      { type: "utterance.start", utterance_id: "utt-1", locale: "en-US" },
      { type: "text.append", utterance_id: "utt-1", text: "Hello " },
      { type: "text.append", utterance_id: "utt-1", text: "world." },
      { type: "text.end", utterance_id: "utt-1" },
    ]);

    const audio = new Uint8Array([1, 0, 2, 0]).buffer;
    socket.message(audio);
    await Promise.resolve();
    expect(onAudioChunk).toHaveBeenCalledWith(audio, "utt-1");

    client.interrupt("voice_lab");
    expect(onPlaybackReset).toHaveBeenCalledTimes(1);
    socket.message(new Uint8Array([3, 0]).buffer);
    await Promise.resolve();
    expect(onAudioChunk).toHaveBeenCalledTimes(1);

    socket.message(
      JSON.stringify({
        type: "utterance.done",
        utterance_id: "utt-1",
        status: "interrupted",
      }),
    );
    await Promise.resolve();
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ status: "interrupted" }),
    );
    expect(client.currentUtteranceId).toBeNull();
  });

  it("cancels while authentication URL resolution is pending", async () => {
    let finishResolvingUrl!: (url: string) => void;
    const createWebSocket = vi.fn(() => socket as unknown as WebSocket);
    const client = new InteractiveTTSClient(
      {},
      {
        resolveUrl: () =>
          new Promise<string>((resolve) => {
            finishResolvingUrl = resolve;
          }),
        createWebSocket,
      },
    );
    const connecting = client.connect();
    client.disconnect();
    finishResolvingUrl("wss://voice.test/interactive");

    await expect(connecting).rejects.toMatchObject({ code: "cancelled" });
    expect(createWebSocket).not.toHaveBeenCalled();
  });

  it("keeps provider error details behind the transport boundary", async () => {
    const onError = vi.fn();
    const client = new InteractiveTTSClient(
      { onError },
      {
        resolveUrl: async () => "wss://voice.test/interactive",
        createWebSocket: () => socket as unknown as WebSocket,
      },
    );
    const connecting = client.connect();
    await Promise.resolve();
    socket.open();
    socket.message(
      JSON.stringify({
        type: "error",
        code: "provider_timeout",
        message: "https://private.test?token=secret C:/private/audio.wav",
        scope: "utterance",
        utterance_id: "C:/private/audio.wav",
        retryable: true,
        provider_payload: { token: "secret" },
      }),
    );

    await expect(connecting).rejects.toMatchObject({
      code: "provider_timeout",
      message: "voice_synthesis_error",
    });
    expect(onError).toHaveBeenCalledWith({
      type: "error",
      code: "provider_timeout",
      message: "voice_synthesis_error",
      scope: "utterance",
      retryable: true,
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("audio.wav");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("secret");
  });

  it("preserves safe quota metadata as a terminal connecting error", async () => {
    const onError = vi.fn();
    const client = new InteractiveTTSClient(
      { onError },
      {
        resolveUrl: async () => "wss://voice.test/interactive",
        createWebSocket: () => socket as unknown as WebSocket,
      },
    );
    const connecting = client.connect();
    const rejected = expect(connecting).rejects.toMatchObject({
      code: "usage.quota_exhausted",
      retryable: false,
      params: { reset_at: "2026-11-01T00:00:00Z", available_actions: ["wait"] },
    });
    await Promise.resolve();
    socket.open();
    socket.message(
      JSON.stringify({
        type: "error",
        code: "usage.quota_exhausted",
        retryable: true,
        message: "private",
        params: { reset_at: "2026-11-01T00:00:00Z", provider_key: "private" },
      }),
    );
    await rejected;
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      code: "usage.quota_exhausted",
      retryable: false,
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private");
    expect(socket.close).toHaveBeenCalled();
  });

  it("rejects a non-canonical server audio format", async () => {
    const client = new InteractiveTTSClient(
      {},
      {
        resolveUrl: async () => "wss://voice.test/interactive",
        createWebSocket: () => socket as unknown as WebSocket,
      },
    );
    const connecting = client.connect();
    await Promise.resolve();
    socket.open();
    socket.message(
      JSON.stringify({
        ...sessionReady,
        audio: { ...sessionReady.audio, sample_rate_hz: 16_000 },
      }),
    );
    await expect(connecting).rejects.toMatchObject({
      code: "provider_output_invalid",
    });
    expect(socket.close).toHaveBeenCalled();
  });
});
