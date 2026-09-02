import { describe, expect, it } from "vitest";

import {
  createAppendAudioEvent,
  createCommitAudioEvent,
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
      message: "The live transcription response couldn't be read.",
    });
  });

  it("does not expose provider error messages or unknown event payloads", () => {
    const privateValue =
      "https://private.example.test/audio?token=secret C:/private/file.wav";

    expect(
      parseVoxtralRealtimeEvent(
        JSON.stringify({
          type: "error",
          error: { message: privateValue, code: "provider_timeout" },
        }),
      ),
    ).toEqual({
      type: "error",
      message: "The live transcription service reported an error.",
      code: "provider_timeout",
    });
    expect(
      parseVoxtralRealtimeEvent(
        JSON.stringify({ type: "vendor.debug", payload: privateValue }),
      ),
    ).toEqual({ type: "other", eventType: "vendor.debug" });
  });
});
