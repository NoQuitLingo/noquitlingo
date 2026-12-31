// @vitest-environment jsdom

import { retireRealtimeCaptionClient } from "@noquitlingo/shared";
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
  it.each(["credentials", "handshake"])(
    "cancels silently when the offer expires during %s",
    async (phase) => {
      let offered = true;
      const socket = new FakeWebSocket("wss://example.invalid");
      const createWebSocket = vi.fn(() => socket as unknown as WebSocket);
      const onDisconnect = vi.fn();
      const client = new RealtimeCaptionClient(
        { onDisconnect },
        {
          createWebSocket,
          resolveUrl: async () => socket.url,
        },
      );
      const connecting = client.connect("continuous", () => offered);
      if (phase === "handshake")
        await vi.waitFor(() => expect(createWebSocket).toHaveBeenCalledOnce());
      offered = false;
      if (phase === "handshake") socket.open();
      await expect(connecting).rejects.toMatchObject({ code: "cancelled" });
      expect(client.connectionState).toBe("disconnected");
      if (phase === "credentials")
        expect(createWebSocket).not.toHaveBeenCalled();
      expect(socket.sent).toEqual([]);
      expect(onDisconnect).not.toHaveBeenCalled();
    },
  );

  it("shares an in-flight finish across owners and rechecks the replacement before authentication", async () => {
    const socket = new FakeWebSocket("wss://example.invalid");
    const client = new RealtimeCaptionClient(
      { onCompleted: () => client.disconnect() },
      {
        createWebSocket: () => socket as unknown as WebSocket,
        resolveUrl: async () => socket.url,
      },
    );
    const connecting = client.connect("dictation");
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.open();
    socket.receive(readyEvent());
    await connecting;
    const completion = client.finishInput();
    const retired = retireRealtimeCaptionClient(client);
    const resolveUrl = vi.fn(async () => socket.url);
    let allowed = true;
    const replacement = new RealtimeCaptionClient(
      {},
      { resolveUrl, canUse: () => allowed },
    );
    const next = replacement.connect("continuous");
    await Promise.resolve();
    expect(resolveUrl).not.toHaveBeenCalled();
    expect(socket.sent).toHaveLength(2);
    allowed = false;
    socket.receive({
      type: "session.completed",
      text: "",
      reason: "client_stop",
    });
    await expect(completion).resolves.toMatchObject({ reason: "client_stop" });
    await retired;
    await expect(next).rejects.toMatchObject({ code: "ai.consent.required" });
    expect(resolveUrl).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it.each(["after dispatch", "after server input end"])(
    "retires %s without sending more audio or a duplicate input.end",
    async (phase) => {
      const socket = new FakeWebSocket("wss://example.invalid");
      const client = new RealtimeCaptionClient(
        {},
        {
          createWebSocket: () => socket as unknown as WebSocket,
          resolveUrl: async () => socket.url,
        },
      );
      const connecting = client.connect("continuous");
      await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
      socket.open();
      const dispatched = phase === "after dispatch";
      const retiring = dispatched ? retireRealtimeCaptionClient(client) : null;
      socket.receive(readyEvent({ mode: "continuous" }));
      await connecting;
      if (!dispatched)
        socket.receive({ type: "input.ended", reason: "max_duration" });
      client.sendAudio(new ArrayBuffer(2));
      const done = retiring ?? retireRealtimeCaptionClient(client);
      expect(socket.sent.map((x) => JSON.parse(String(x)).type)).toEqual(
        dispatched ? ["session.start", "input.end"] : ["session.start"],
      );
      expect(socket.readyState).toBe(FakeWebSocket.OPEN);
      socket.receive({
        type: "session.completed",
        text: "",
        reason: "client_stop",
      });
      await done;
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    },
  );

  it("bounds a stalled finish and never opens a cancelled replacement", async () => {
    vi.useFakeTimers();
    try {
      const disconnect = vi.fn();
      const retired = retireRealtimeCaptionClient({
        connectionState: "ready",
        finishInput: () => new Promise(() => {}),
        disconnect,
      });
      const resolveUrl = vi.fn(async () => "wss://example.invalid");
      const replacement = new RealtimeCaptionClient({}, { resolveUrl });
      const next = expect(
        replacement.connect("continuous"),
      ).rejects.toMatchObject({ code: "cancelled" });
      replacement.disconnect();
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.all([retired, next]);
      expect(disconnect).toHaveBeenCalledOnce();
      expect(resolveUrl).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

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
      message: "realtime_caption_error",
    });
    expect(onError).toHaveBeenCalledWith({
      type: "error",
      code: "provider_unavailable",
      message: "realtime_caption_error",
      retryable: true,
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("audio.wav");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("secret");
  });
});
