import { beforeEach, describe, expect, it, vi } from "vitest";

import { InteractiveTTSClient } from "./interactive-tts";

class FakeWebSocket {
  readyState = 0;
  binaryType = "blob";
  sent: string[] = [];
  closed = false;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  send(message: string) {
    this.sent.push(message);
  }

  close() {
    this.closed = true;
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  receive(data: string | ArrayBuffer) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

const readyEvent = {
  type: "session.ready",
  session_id: "tts_s_1",
  profile_id: "profile-1",
  audio: {
    encoding: "pcm_s16le",
    sample_rate_hz: 24000,
    channels: 1,
  },
};

async function createConnectedClient(callbacks = {}) {
  const socket = new FakeWebSocket();
  const getToken = vi.fn(async () => "access-token");
  const resolveUrl = vi.fn(
    () => "wss://backend.test/interactive?token=access-token",
  );
  const client = new InteractiveTTSClient(callbacks, {
    getToken,
    resolveUrl,
    createWebSocket: () => socket as unknown as WebSocket,
    connectTimeoutMs: 100,
  });
  const connected = client.connect("profile-1");
  await vi.waitFor(() => expect(getToken).toHaveBeenCalled());
  socket.open();
  socket.receive(JSON.stringify(readyEvent));
  await connected;
  return { client, socket, getToken, resolveUrl };
}

describe("InteractiveTTSClient", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("awaits auth and sends one provider-neutral session.start", async () => {
    const { socket, getToken, resolveUrl } = await createConnectedClient();

    expect(getToken).toHaveBeenCalledTimes(1);
    expect(resolveUrl).toHaveBeenCalledWith(
      "/api/voice/synthesis/interactive/ws",
      "access-token",
    );
    expect(socket.binaryType).toBe("arraybuffer");
    expect(socket.sent.map((message) => JSON.parse(message))).toEqual([
      {
        type: "session.start",
        protocol_version: 1,
        profile_id: "profile-1",
      },
    ]);
  });

  it("returns to disconnected when auth token loading fails", async () => {
    const client = new InteractiveTTSClient(
      {},
      {
        getToken: async () => {
          throw new Error("token storage unavailable");
        },
      },
    );

    await expect(client.connect()).rejects.toThrow("token storage unavailable");
    expect(client.connectionState).toBe("disconnected");
  });

  it("streams text, forwards canonical audio, and rejects bytes after done", async () => {
    const onAudioChunk = vi.fn();
    const onUtteranceDone = vi.fn();
    const { client, socket } = await createConnectedClient({
      onAudioChunk,
      onUtteranceDone,
    });
    const utteranceId = client.startUtterance("en-US");
    client.appendText(utteranceId, "Hello ");
    client.appendText(utteranceId, "world.");
    client.endText(utteranceId);
    const audio = new Uint8Array([1, 0, 2, 0]).buffer;

    socket.receive(audio);
    expect(onAudioChunk).toHaveBeenCalledWith(audio, utteranceId);
    socket.receive(
      JSON.stringify({
        type: "utterance.done",
        utterance_id: utteranceId,
        status: "completed",
      }),
    );
    socket.receive(audio);

    expect(onUtteranceDone).toHaveBeenCalledWith({
      type: "utterance.done",
      utterance_id: utteranceId,
      status: "completed",
    });
    expect(onAudioChunk).toHaveBeenCalledTimes(1);
    expect(socket.sent.map((message) => JSON.parse(message)).slice(1)).toEqual([
      {
        type: "utterance.start",
        utterance_id: utteranceId,
        locale: "en-US",
      },
      {
        type: "text.append",
        utterance_id: utteranceId,
        text: "Hello ",
      },
      {
        type: "text.append",
        utterance_id: utteranceId,
        text: "world.",
      },
      { type: "text.end", utterance_id: utteranceId },
    ]);
  });

  it("keeps provider messages and unknown payload fields behind the transport boundary", async () => {
    const onError = vi.fn();
    const { socket } = await createConnectedClient({ onError });

    socket.receive(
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

    expect(onError).toHaveBeenCalledWith({
      type: "error",
      code: "provider_timeout",
      message: "The speech service reported an error.",
      scope: "utterance",
      retryable: true,
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("audio.wav");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("secret");
  });

  it("stops local playback and suppresses late audio before interruption completes", async () => {
    const onPlaybackReset = vi.fn();
    const onAudioChunk = vi.fn();
    const { client, socket } = await createConnectedClient({
      onPlaybackReset,
      onAudioChunk,
    });
    const utteranceId = client.startUtterance();

    client.interrupt("user_spoke");
    socket.receive(new Uint8Array([1, 0]).buffer);

    expect(onPlaybackReset).toHaveBeenCalledTimes(1);
    expect(onAudioChunk).not.toHaveBeenCalled();
    expect(JSON.parse(socket.sent.at(-1) ?? "{}")).toEqual({
      type: "utterance.interrupt",
      utterance_id: utteranceId,
      reason: "user_spoke",
    });
  });

  it("waits for session.closed during graceful close", async () => {
    const { client, socket } = await createConnectedClient();
    const closing = client.close();

    expect(JSON.parse(socket.sent.at(-1) ?? "{}")).toEqual({
      type: "session.close",
    });
    socket.receive(
      JSON.stringify({ type: "session.closed", session_id: "tts_s_1" }),
    );
    await closing;

    expect(socket.closed).toBe(true);
    expect(client.connectionState).toBe("disconnected");
  });
});
