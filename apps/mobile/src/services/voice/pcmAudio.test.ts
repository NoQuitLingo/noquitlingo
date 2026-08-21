import { describe, expect, it } from "vitest";

import {
  calculatePcm16Level,
  normalizePcm16Mono,
  PcmChunkAccumulator,
} from "./pcmAudio";

function pcmBuffer(samples: number[]): ArrayBuffer {
  const output = new ArrayBuffer(samples.length * 2);
  const view = new DataView(output);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return output;
}

function pcmSamples(buffer: ArrayBuffer): number[] {
  const view = new DataView(buffer);
  return Array.from({ length: buffer.byteLength / 2 }, (_, index) =>
    view.getInt16(index * 2, true),
  );
}

describe("mobile realtime PCM normalization", () => {
  it("downmixes stereo and resamples to the canonical input rate", () => {
    const stereo48Khz = pcmBuffer([
      1_000, 3_000, 2_000, 4_000, 3_000, 5_000, 4_000, 6_000, 5_000, 7_000,
      6_000, 8_000,
    ]);

    const normalized = normalizePcm16Mono(stereo48Khz, 48_000, 2, 16_000);

    expect(pcmSamples(normalized)).toEqual([2_000, 7_000]);
  });

  it("reports a bounded microphone level", () => {
    expect(calculatePcm16Level(pcmBuffer([0, 0, 0]))).toBe(0);
    expect(calculatePcm16Level(pcmBuffer([32_767, -32_768]))).toBe(1);
  });
});

describe("PcmChunkAccumulator", () => {
  it("copies chunks into bounded playback segments and flushes the tail", () => {
    const accumulator = new PcmChunkAccumulator(6);
    const first = new Uint8Array([1, 2, 3, 4]).buffer;
    const second = new Uint8Array([5, 6, 7, 8]).buffer;

    expect(accumulator.append(first)).toBeNull();
    expect(Array.from(accumulator.append(second) ?? [])).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(accumulator.pendingBytes).toBe(0);

    accumulator.append(new Uint8Array([9, 10]).buffer);
    expect(Array.from(accumulator.flush() ?? [])).toEqual([9, 10]);
    expect(accumulator.flush()).toBeNull();
  });
});
