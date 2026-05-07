import { describe, expect, it } from "vitest";

import {
  createAppendAudioEvent,
  createCommitAudioEvent,
  appendRealtimeCaptionProvider,
  appendRealtimeCaptionProxyUpstreamUrl,
  floatTo16BitPcm,
  parseVoxtralRealtimeEvent,
  resampleLinear,
} from "./voxtralRealtime";

describe("voxtralRealtime helpers", () => {
  it("converts float audio samples to little-endian PCM16", () => {
    const pcm = floatTo16BitPcm(new Float32Array([-1, 0, 1]));

    expect(Array.from(new Uint8Array(pcm.buffer))).toEqual([
      0x00, 0x80, 0x00, 0x00, 0xff, 0x7f,
    ]);
  });

  it("resamples mono audio with linear interpolation", () => {
    const resampled = resampleLinear(new Float32Array([0, 1, 0]), 3, 2);

    expect(Array.from(resampled)).toEqual([0, 0.5]);
  });

  it("builds vLLM append events with base64 PCM audio", () => {
    const event = createAppendAudioEvent(new Int16Array([0, 32767]));

    expect(event).toEqual({
      type: "input_audio_buffer.append",
      audio: "AAD/fw==",
    });
  });

  it("builds final commit events without closing the transport", () => {
    expect(createCommitAudioEvent(true)).toEqual({
      type: "input_audio_buffer.commit",
      final: true,
    });
  });

  it("builds non-final commit events to prime realtime streaming", () => {
    expect(createCommitAudioEvent(false)).toEqual({
      type: "input_audio_buffer.commit",
      final: false,
    });
  });

  it("parses transcription delta events", () => {
    expect(
      parseVoxtralRealtimeEvent(
        JSON.stringify({ type: "transcription.delta", delta: "hello" }),
      ),
    ).toEqual({ type: "transcription.delta", delta: "hello" });
  });

  it("returns an error event for invalid JSON", () => {
    expect(parseVoxtralRealtimeEvent("not json")).toEqual({
      type: "error",
      message: "Received non-JSON realtime event",
    });
  });

  it("adds upstream realtime url to backend proxy websocket urls", () => {
    expect(
      appendRealtimeCaptionProxyUpstreamUrl(
        "ws://app.example.com/api/realtime-captions/ws",
        "ws://127.0.0.1:8001/v1/realtime",
      ),
    ).toBe(
      "ws://app.example.com/api/realtime-captions/ws?upstream_url=ws%3A%2F%2F127.0.0.1%3A8001%2Fv1%2Frealtime",
    );
  });

  it("adds selected provider to backend proxy websocket urls", () => {
    expect(
      appendRealtimeCaptionProvider(
        "ws://app.example.com/api/realtime-captions/ws",
        "fun_asr",
      ),
    ).toBe("ws://app.example.com/api/realtime-captions/ws?provider=fun_asr");
  });
});
