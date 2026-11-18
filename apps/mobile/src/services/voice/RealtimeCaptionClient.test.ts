import { describe, expect, it, vi } from "vitest";

import { RealtimeCaptionClient } from "./RealtimeCaptionClient";

class FakeWebSocket {
  readyState = 0;
  sent: Array<string | ArrayBuffer> = [];
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;

  close() {
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
}

describe("mobile RealtimeCaptionClient", () => {
  it("authenticates the canonical continuous binary PCM session", async () => {
    let socket: FakeWebSocket | null = null;
    const partial = vi.fn();
    const client = new RealtimeCaptionClient(
      { onPartial: partial },
      {
        createWebSocket: () => {
          socket = new FakeWebSocket();
          return socket as unknown as WebSocket;
        },
        resolveUrl: vi.fn(
          async () => "wss://api.example/api/voice/captions/ws?token=redacted",
        ),
      },
    );

    const connecting = client.connect("continuous");
    await vi.waitFor(() => expect(socket).not.toBeNull());
    const activeSocket = socket as unknown as FakeWebSocket;
    activeSocket.open();
    expect(JSON.parse(String(activeSocket.sent[0]))).toEqual({
      type: "session.start",
      protocol_version: 1,
      mode: "continuous",
      language: "auto",
    });
    activeSocket.receive({
      type: "session.ready",
      protocol_version: 1,
      session_id: "caption-session-1",
      mode: "continuous",
      input_audio: {
        encoding: "pcm_s16le",
        sample_rate_hz: 16_000,
        channels: 1,
      },
      limits: { max_seconds: 14_400 },
    });
    await connecting;

    const pcm = new Int16Array([3, -3]).buffer;
    client.sendAudio(pcm);
    expect(activeSocket.sent.at(-1)).toBe(pcm);
    activeSocket.receive({
      type: "transcript.partial",
      segment_id: 1,
      revision: 4,
      text: "replacement snapshot",
    });
    expect(partial).toHaveBeenCalledWith({
      type: "transcript.partial",
      segment_id: 1,
      revision: 4,
      text: "replacement snapshot",
    });
  });

  it("settles a pending connection when playback pauses before session.ready", async () => {
    let socket: FakeWebSocket | null = null;
    const client = new RealtimeCaptionClient(
      {},
      {
        createWebSocket: () => {
          socket = new FakeWebSocket();
          return socket as unknown as WebSocket;
        },
        resolveUrl: async () => "wss://api.example/voice",
      },
    );
    const connecting = client.connect("continuous");
    const cancelled = expect(connecting).rejects.toMatchObject({
      code: "provider_unavailable",
    });
    await vi.waitFor(() => expect(socket).not.toBeNull());
    client.disconnect();
    await cancelled;
    expect(client.connectionState).toBe("disconnected");
  });

  it("keeps transcription service error details behind the transport boundary", async () => {
    let socket: FakeWebSocket | null = null;
    const onError = vi.fn();
    const onDisconnect = vi.fn();
    const client = new RealtimeCaptionClient(
      { onError, onDisconnect },
      {
        createWebSocket: () => {
          socket = new FakeWebSocket();
          return socket as unknown as WebSocket;
        },
        resolveUrl: vi.fn(async () => "wss://api.example/voice"),
      },
    );

    const connecting = client.connect("dictation");
    await vi.waitFor(() => expect(socket).not.toBeNull());
    const activeSocket = socket as unknown as FakeWebSocket;
    activeSocket.open();
    activeSocket.receive({
      type: "session.ready",
      protocol_version: 1,
      session_id: "caption-session-1",
      mode: "dictation",
      input_audio: {
        encoding: "pcm_s16le",
        sample_rate_hz: 16_000,
        channels: 1,
      },
      limits: { max_seconds: 60 },
    });
    await connecting;

    activeSocket.receive({
      type: "error",
      code: "provider_timeout",
      message: "https://private.test?token=secret C:/private/audio.wav",
      retryable: true,
      provider_payload: { token: "secret" },
    });

    // A generic disconnect would retire the mobile controller before it can
    // consume the structured error and mask this code with connection_closed.
    expect(onDisconnect).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith({
      type: "error",
      code: "provider_timeout",
      message: "realtime_caption_error",
      retryable: true,
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("audio.wav");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("secret");
  });
});
