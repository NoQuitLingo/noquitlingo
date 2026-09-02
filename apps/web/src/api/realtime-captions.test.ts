// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";

import { RealtimeCaptionClient } from "./realtime-captions";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  sent: Array<string | ArrayBuffer> = [];
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;

  constructor(readonly url: string) {}

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  receive(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }
}

function readyEvent(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

describe("RealtimeCaptionClient", () => {
  it("uses the authenticated provider-neutral binary PCM protocol", async () => {
    const partial = vi.fn();
    const final = vi.fn();
    let socket: FakeWebSocket | null = null;
    const client = new RealtimeCaptionClient(
      { onFinal: final, onPartial: partial },
      {
        createWebSocket: (url) => {
          socket = new FakeWebSocket(url);
          return socket as unknown as WebSocket;
        },
        resolveUrl: vi.fn(
          async () => "wss://api.example/api/voice/captions/ws?token=redacted",
        ),
      },
    );

    const connecting = client.connect("dictation");
    await vi.waitFor(() => expect(socket).not.toBeNull());
    const activeSocket = socket as unknown as FakeWebSocket;
    activeSocket.open();
    expect(JSON.parse(String(activeSocket.sent[0]))).toEqual({
      type: "session.start",
      protocol_version: 1,
      mode: "dictation",
      language: "auto",
    });
    activeSocket.receive(readyEvent());
    await connecting;

    const pcm = new Int16Array([1, -1]).buffer;
    client.sendAudio(pcm);
    expect(activeSocket.sent.at(-1)).toBe(pcm);

    activeSocket.receive({
      type: "transcript.partial",
      segment_id: 1,
      revision: 2,
      text: "corrected hypothesis",
    });
    activeSocket.receive({
      type: "transcript.final",
      segment_id: 1,
      text: "Corrected hypothesis.",
    });
    expect(partial).toHaveBeenCalledWith({
      type: "transcript.partial",
      segment_id: 1,
      revision: 2,
      text: "corrected hypothesis",
    });
    expect(final).toHaveBeenCalledWith({
      type: "transcript.final",
      segment_id: 1,
      text: "Corrected hypothesis.",
    });

    const completed = client.finishInput();
    expect(JSON.parse(String(activeSocket.sent.at(-1)))).toEqual({
      type: "input.end",
    });
    activeSocket.receive({
      type: "session.completed",
      text: "Corrected hypothesis.",
      reason: "client_stop",
    });
    await expect(completed).resolves.toMatchObject({
      text: "Corrected hypothesis.",
      reason: "client_stop",
    });
  });

  it("rejects a server audio contract that clients cannot send", async () => {
    let socket: FakeWebSocket | null = null;
    const client = new RealtimeCaptionClient(
      {},
      {
        createWebSocket: (url) => {
          socket = new FakeWebSocket(url);
          return socket as unknown as WebSocket;
        },
        resolveUrl: async () => "wss://api.example/api/voice/captions/ws",
      },
    );
    const connecting = client.connect("dictation");
    await vi.waitFor(() => expect(socket).not.toBeNull());
    const activeSocket = socket as unknown as FakeWebSocket;
    activeSocket.open();
    activeSocket.receive(
      readyEvent({
        input_audio: {
          encoding: "opus",
          sample_rate_hz: 48_000,
          channels: 1,
        },
      }),
    );

    await expect(connecting).rejects.toMatchObject({
      code: "audio_format_invalid",
    });
  });

  it("rejects a provider error received before session.ready", async () => {
    let socket: FakeWebSocket | null = null;
    const onError = vi.fn();
    const client = new RealtimeCaptionClient(
      { onError },
      {
        createWebSocket: (url) => {
          socket = new FakeWebSocket(url);
          return socket as unknown as WebSocket;
        },
        resolveUrl: async () => "wss://api.example/api/voice/captions/ws",
      },
    );
    const connecting = client.connect("dictation");
    await vi.waitFor(() => expect(socket).not.toBeNull());
    const activeSocket = socket as unknown as FakeWebSocket;
    activeSocket.open();
    activeSocket.receive({
      type: "error",
      code: "provider_unavailable",
      message: "https://private.test?token=secret C:/private/audio.wav",
      retryable: true,
      provider_payload: { token: "secret" },
    });

    await expect(connecting).rejects.toMatchObject({
      code: "provider_unavailable",
      message: "The live transcription service reported an error.",
    });
    expect(onError).toHaveBeenCalledWith({
      type: "error",
      code: "provider_unavailable",
      message: "The live transcription service reported an error.",
      retryable: true,
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("audio.wav");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("secret");
  });
});
