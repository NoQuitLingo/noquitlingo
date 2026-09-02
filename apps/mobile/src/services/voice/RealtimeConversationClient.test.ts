import { beforeEach, describe, expect, it, vi } from "vitest";

import { RealtimeConversationClient } from "./RealtimeConversationClient";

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
  protocol_version: 1,
  session_id: "session-1",
  profile_id: "gemini-live",
  input_audio: {
    encoding: "pcm_s16le",
    sample_rate_hz: 16_000,
    channels: 1,
  },
  output_audio: {
    encoding: "pcm_s16le",
    sample_rate_hz: 24_000,
    channels: 1,
  },
};

describe("RealtimeConversationClient", () => {
  let socket: FakeWebSocket;

  beforeEach(() => {
    socket = new FakeWebSocket();
  });

  it("sends continuous PCM and handles transcripts and interruption", async () => {
    const onAudioChunk = vi.fn();
    const onInputReady = vi.fn();
    const onPlaybackReset = vi.fn();
    const onResponseDone = vi.fn();
    const onTranscript = vi.fn();
    const client = new RealtimeConversationClient(
      {
        onAudioChunk,
        onInputReady,
        onPlaybackReset,
        onResponseDone,
        onTranscript,
      },
      {
        resolveUrl: vi.fn(async () => "wss://voice.test/conversation?token=x"),
        createWebSocket: () => socket as unknown as WebSocket,
      },
    );

    const connecting = client.connect({
      systemInstruction: "Coach the learner.",
      profileId: "gemini-live",
    });
    await Promise.resolve();
    socket.open();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
      type: "session.start",
      protocol_version: 1,
      system_instruction: "Coach the learner.",
      profile_id: "gemini-live",
    });

    socket.message(JSON.stringify(sessionReady));
    socket.message(JSON.stringify({ type: "input.ready", turn_id: "turn-1" }));
    await expect(connecting).resolves.toMatchObject({
      session_id: "session-1",
    });
    expect(onInputReady).toHaveBeenCalledWith("turn-1");

    const microphoneAudio = new Uint8Array([4, 0, 5, 0]).buffer;
    client.sendAudio(microphoneAudio);
    expect(socket.send).toHaveBeenLastCalledWith(microphoneAudio);

    socket.message(
      JSON.stringify({
        type: "response.started",
        response_id: "response-1",
        turn_id: "turn-1",
      }),
    );
    socket.message(
      JSON.stringify({
        type: "transcript.delta",
        transcript_id: "transcript-1",
        turn_id: "turn-1",
        role: "assistant",
        text: "Hello",
      }),
    );
    const outputAudio = new Uint8Array([1, 0, 2, 0]).buffer;
    socket.message(outputAudio);
    await Promise.resolve();
    expect(onTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ role: "assistant", text: "Hello" }),
    );
    expect(onAudioChunk).toHaveBeenCalledWith(outputAudio, "response-1");

    client.interrupt(125);
    expect(onPlaybackReset).toHaveBeenCalledTimes(1);
    expect(JSON.parse(socket.send.mock.calls.at(-1)?.[0])).toEqual({
      type: "response.interrupt",
      response_id: "response-1",
      played_output_ms: 125,
    });
    socket.message(new Uint8Array([3, 0]).buffer);
    await Promise.resolve();
    expect(onAudioChunk).toHaveBeenCalledTimes(1);

    socket.message(
      JSON.stringify({
        type: "response.done",
        response_id: "response-1",
        turn_id: "turn-1",
        status: "interrupted",
      }),
    );
    await Promise.resolve();
    expect(onResponseDone).toHaveBeenCalledWith(
      expect.objectContaining({ status: "interrupted" }),
    );
    expect(client.responseId).toBeNull();
  });

  it("drops queued control events after disconnect", async () => {
    const onResponseStarted = vi.fn();
    const client = new RealtimeConversationClient(
      { onResponseStarted },
      {
        resolveUrl: async () => "wss://voice.test/conversation",
        createWebSocket: () => socket as unknown as WebSocket,
      },
    );
    const connecting = client.connect({});
    await Promise.resolve();
    socket.open();
    socket.message(JSON.stringify(sessionReady));
    await connecting;

    socket.message(
      JSON.stringify({
        type: "response.started",
        response_id: "stale-response",
        turn_id: "stale-turn",
      }),
    );
    client.disconnect();
    await Promise.resolve();

    expect(onResponseStarted).not.toHaveBeenCalled();
    expect(client.responseId).toBeNull();
  });

  it("cancels while authentication URL resolution is pending", async () => {
    let finishResolvingUrl!: (url: string) => void;
    const createWebSocket = vi.fn(() => socket as unknown as WebSocket);
    const client = new RealtimeConversationClient(
      {},
      {
        resolveUrl: () =>
          new Promise<string>((resolve) => {
            finishResolvingUrl = resolve;
          }),
        createWebSocket,
      },
    );
    const connecting = client.connect({});
    client.disconnect();
    finishResolvingUrl("wss://voice.test/conversation");

    await expect(connecting).rejects.toMatchObject({ code: "cancelled" });
    expect(createWebSocket).not.toHaveBeenCalled();
  });

  it("keeps provider error details behind the transport boundary", async () => {
    const onError = vi.fn();
    const client = new RealtimeConversationClient(
      { onError },
      {
        resolveUrl: async () => "wss://voice.test/conversation",
        createWebSocket: () => socket as unknown as WebSocket,
      },
    );
    const connecting = client.connect({});
    await Promise.resolve();
    socket.open();
    socket.message(
      JSON.stringify({
        type: "error",
        code: "provider_timeout",
        message: "https://private.test?token=secret C:/private/audio.wav",
        turn_id: "C:/private/turn.txt",
        retryable: true,
        provider_payload: { token: "secret" },
      }),
    );

    await expect(connecting).rejects.toMatchObject({
      code: "provider_timeout",
      message: "The live conversation service reported an error.",
    });
    expect(onError).toHaveBeenCalledWith({
      type: "error",
      code: "provider_timeout",
      message: "The live conversation service reported an error.",
      retryable: true,
    });
    expect(JSON.stringify(onError.mock.calls)).not.toContain("private.test");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("turn.txt");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("secret");
  });

  it("rejects an incompatible input format", async () => {
    const client = new RealtimeConversationClient(
      {},
      {
        resolveUrl: async () => "wss://voice.test/conversation",
        createWebSocket: () => socket as unknown as WebSocket,
      },
    );
    const connecting = client.connect({});
    await Promise.resolve();
    socket.open();
    socket.message(
      JSON.stringify({
        ...sessionReady,
        input_audio: { ...sessionReady.input_audio, channels: 2 },
      }),
    );
    await expect(connecting).rejects.toMatchObject({
      code: "provider_output_invalid",
    });
  });
});
