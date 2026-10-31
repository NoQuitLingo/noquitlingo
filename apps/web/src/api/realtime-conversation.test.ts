// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAccessToken } from "./auth";
import { RealtimeConversationClient } from "./realtime-conversation";
import { resolveAuthedWsUrl } from "../utils/backendEndpoint";

vi.mock("./auth", () => ({ getAccessToken: vi.fn() }));
vi.mock("../utils/backendEndpoint", () => ({
  resolveAuthedWsUrl: vi.fn(),
}));

const playbackEvents: string[] = [];

class FakeAudioBufferSource {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;

  connect() {}
  disconnect() {}
  start() {
    playbackEvents.push("audio.start");
  }
  stop() {
    playbackEvents.push("audio.stop");
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  state: AudioContextState = "running";
  sampleRate: number;
  currentTime = 0;
  destination = {} as AudioDestinationNode;
  audioWorklet = { addModule: vi.fn(async () => {}) };
  source = { connect: vi.fn(), disconnect: vi.fn() };

  constructor(options?: AudioContextOptions) {
    this.sampleRate = options?.sampleRate ?? 48_000;
    FakeAudioContext.instances.push(this);
  }

  resume = vi.fn(async () => {});
  close = vi.fn(async () => {
    this.state = "closed";
  });
  createMediaStreamSource = vi.fn(
    () => this.source as unknown as MediaStreamAudioSourceNode,
  );
  createBuffer = vi.fn(
    (_channels: number, length: number, sampleRate: number) =>
      ({
        duration: length / sampleRate,
        getChannelData: () => new Float32Array(length),
      }) as unknown as AudioBuffer,
  );
  createBufferSource = vi.fn(
    () => new FakeAudioBufferSource() as unknown as AudioBufferSourceNode,
  );
}

class FakeAudioWorkletNode {
  port = {
    onmessage: null as ((event: MessageEvent<Float32Array>) => void) | null,
  };

  constructor(_context: AudioContext, _name: string) {}

  disconnect() {}
}

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static latest: FakeWebSocket | null = null;

  readyState = FakeWebSocket.CONNECTING;
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public readonly url: string) {
    FakeWebSocket.latest = this;
  }

  send(message: string | ArrayBuffer) {
    this.sent.push(message);
    if (typeof message === "string" && message.includes("response.interrupt")) {
      playbackEvents.push("interrupt.sent");
    }
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  receive(data: string | ArrayBuffer) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

const mediaTrack = { stop: vi.fn() };
const mediaStream = {
  getTracks: () => [mediaTrack],
} as unknown as MediaStream;

describe("RealtimeConversationClient", () => {
  beforeEach(() => {
    playbackEvents.length = 0;
    FakeAudioContext.instances.length = 0;
    FakeWebSocket.latest = null;
    mediaTrack.stop.mockClear();
    vi.mocked(getAccessToken).mockResolvedValue("access-token");
    vi.mocked(resolveAuthedWsUrl).mockReturnValue(
      "wss://backend.test/api/voice/conversation/ws?token=access-token",
    );
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => mediaStream) },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses the authenticated provider-neutral conversation protocol", async () => {
    const client = new RealtimeConversationClient();
    const connecting = client.connect({
      systemInstruction: "Be a concise tutor.",
      profileId: "gemini-conversation-default",
    });
    await vi.waitFor(() => expect(FakeWebSocket.latest).not.toBeNull());
    const socket = FakeWebSocket.latest!;

    socket.open();
    expect(JSON.parse(String(socket.sent[0]))).toEqual({
      type: "session.start",
      protocol_version: 1,
      system_instruction: "Be a concise tutor.",
      profile_id: "gemini-conversation-default",
    });
    socket.receive(
      JSON.stringify({
        type: "session.ready",
        output_audio: {
          encoding: "pcm_s16le",
          sample_rate_hz: 24_000,
          channels: 1,
        },
      }),
    );
    await connecting;

    socket.receive(JSON.stringify({ type: "input.ready", turn_id: "turn-1" }));
    client.finishInput();
    expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({
      type: "input.end",
      turn_id: "turn-1",
    });

    client.disconnect();
    expect(mediaTrack.stop).toHaveBeenCalledTimes(1);
  });

  it("keeps provider error details behind the transport boundary", async () => {
    const client = new RealtimeConversationClient();
    const onError = vi.fn();
    client.onError = onError;
    const connecting = client.connect({ systemInstruction: "Be helpful." });
    await vi.waitFor(() => expect(FakeWebSocket.latest).not.toBeNull());
    const socket = FakeWebSocket.latest!;
    socket.open();
    socket.receive(
      JSON.stringify({
        type: "session.ready",
        output_audio: {
          encoding: "pcm_s16le",
          sample_rate_hz: 24_000,
          channels: 1,
        },
      }),
    );
    await connecting;

    socket.receive(
      JSON.stringify({
        type: "error",
        code: "provider_timeout",
        message: "https://private.test?token=secret C:/private/audio.wav",
        provider_payload: { token: "secret" },
      }),
    );

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      message: "realtime_conversation_error",
      code: "provider_timeout",
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("audio.wav");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("secret");

    client.disconnect();
  });

  it("preserves quota metadata without exposing the upstream message or reconnecting", async () => {
    const client = new RealtimeConversationClient();
    const onError = vi.fn();
    client.onError = onError;
    const connecting = client.connect({ systemInstruction: "Be helpful." });
    const rejected = expect(connecting).rejects.toMatchObject({
      code: "usage.quota_exhausted",
      retryable: false,
      params: { reset_at: "2026-11-01T00:00:00Z", available_actions: ["wait"] },
    });
    await vi.waitFor(() => expect(FakeWebSocket.latest).not.toBeNull());
    const socket = FakeWebSocket.latest!;
    socket.open();
    socket.receive(
      JSON.stringify({
        type: "error",
        code: "usage.quota_exhausted",
        retryable: true,
        message: "private",
        params: { reset_at: "2026-11-01T00:00:00Z", provider_key: "private" },
      }),
    );
    await rejected;
    expect(onError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private");
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.latest).toBe(socket);
  });

  it("stops local audio before sending response.interrupt", async () => {
    const client = new RealtimeConversationClient();
    const connecting = client.connect({ systemInstruction: "Be helpful." });
    await vi.waitFor(() => expect(FakeWebSocket.latest).not.toBeNull());
    const socket = FakeWebSocket.latest!;
    socket.open();
    socket.receive(
      JSON.stringify({
        type: "session.ready",
        output_audio: {
          encoding: "pcm_s16le",
          sample_rate_hz: 24_000,
          channels: 1,
        },
      }),
    );
    await connecting;

    socket.receive(
      JSON.stringify({ type: "response.started", response_id: "response-1" }),
    );
    socket.receive(new Uint8Array([1, 0, 2, 0]).buffer);
    client.interrupt(125.4);

    expect(playbackEvents).toEqual([
      "audio.start",
      "audio.stop",
      "interrupt.sent",
    ]);
    expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({
      type: "response.interrupt",
      response_id: "response-1",
      played_output_ms: 125,
    });

    client.disconnect();
  });
});
