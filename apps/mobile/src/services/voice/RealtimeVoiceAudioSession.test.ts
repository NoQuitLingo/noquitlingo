import { describe, expect, it, vi } from "vitest";

import { isValidPcm16Frame } from "./RealtimeVoiceAudioSession";
import { FakeRealtimeVoiceAudioSession } from "./testing/FakeRealtimeVoiceAudioSession";

describe("RealtimeVoiceAudioSession seam", () => {
  it("accepts only non-empty sample-aligned PCM16 frames", () => {
    expect(isValidPcm16Frame(new ArrayBuffer(2))).toBe(true);
    expect(isValidPcm16Frame(new ArrayBuffer(0))).toBe(false);
    expect(isValidPcm16Frame(new ArrayBuffer(3))).toBe(false);
  });

  it("clears output locally and rejects callbacks after idempotent close", async () => {
    const onInputPcm = vi.fn();
    const onPlaybackChange = vi.fn();
    const session = new FakeRealtimeVoiceAudioSession({
      onInputPcm,
      onPlaybackChange,
    });
    const frame = new Uint8Array([1, 0]).buffer;

    await session.prepare();
    await session.startCapture();
    session.enqueueOutput(frame);
    session.emitInput(frame);

    expect(session.output).toHaveLength(1);
    expect(onInputPcm).toHaveBeenCalledTimes(1);

    session.clearOutput();
    expect(session.output).toHaveLength(0);
    expect(onPlaybackChange).toHaveBeenLastCalledWith(false);

    await session.close();
    await session.close();
    session.enqueueOutput(frame);
    session.emitInput(frame);
    session.fail(new Error("late"));

    expect(session.closed).toBe(true);
    expect(session.output).toHaveLength(0);
    expect(onInputPcm).toHaveBeenCalledTimes(1);
  });
});
