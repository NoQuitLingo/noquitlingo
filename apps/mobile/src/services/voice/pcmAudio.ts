export const CONVERSATION_INPUT_SAMPLE_RATE_HZ = 16_000;
export const VOICE_OUTPUT_SAMPLE_RATE_HZ = 24_000;
export const PCM16_BYTES_PER_SAMPLE = 2;

export function copyArrayBufferView(view: ArrayBufferView): ArrayBuffer {
  return view.buffer.slice(
    view.byteOffset,
    view.byteOffset + view.byteLength,
  ) as ArrayBuffer;
}

export function calculatePcm16Level(pcm: ArrayBuffer): number {
  if (pcm.byteLength < PCM16_BYTES_PER_SAMPLE) return 0;
  const view = new DataView(pcm);
  const sampleCount = Math.floor(pcm.byteLength / PCM16_BYTES_PER_SAMPLE);
  let sumSquares = 0;
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = view.getInt16(index * PCM16_BYTES_PER_SAMPLE, true) / 32768;
    sumSquares += sample * sample;
  }
  return Math.min(1, Math.sqrt(sumSquares / sampleCount) * 4);
}

export function normalizePcm16Mono(
  pcm: ArrayBuffer,
  sourceSampleRateHz: number,
  sourceChannels: number,
  targetSampleRateHz = CONVERSATION_INPUT_SAMPLE_RATE_HZ,
): ArrayBuffer {
  if (
    pcm.byteLength === 0 ||
    pcm.byteLength % PCM16_BYTES_PER_SAMPLE !== 0 ||
    !Number.isFinite(sourceSampleRateHz) ||
    sourceSampleRateHz <= 0 ||
    !Number.isInteger(sourceChannels) ||
    sourceChannels <= 0
  ) {
    return new ArrayBuffer(0);
  }

  if (sourceChannels === 1 && sourceSampleRateHz === targetSampleRateHz) {
    return pcm.slice(0);
  }

  const source = new DataView(pcm);
  const sourceFrameCount = Math.floor(
    pcm.byteLength / (PCM16_BYTES_PER_SAMPLE * sourceChannels),
  );
  if (sourceFrameCount === 0) return new ArrayBuffer(0);

  const mono = new Float32Array(sourceFrameCount);
  for (let frame = 0; frame < sourceFrameCount; frame += 1) {
    let total = 0;
    for (let channel = 0; channel < sourceChannels; channel += 1) {
      const offset =
        (frame * sourceChannels + channel) * PCM16_BYTES_PER_SAMPLE;
      total += source.getInt16(offset, true);
    }
    mono[frame] = total / sourceChannels;
  }

  const outputFrameCount = Math.max(
    1,
    Math.round((sourceFrameCount * targetSampleRateHz) / sourceSampleRateHz),
  );
  const output = new ArrayBuffer(outputFrameCount * PCM16_BYTES_PER_SAMPLE);
  const outputView = new DataView(output);

  if (sourceFrameCount === 1 || outputFrameCount === 1) {
    const sample = clampPcm16(mono[0]);
    for (let index = 0; index < outputFrameCount; index += 1) {
      outputView.setInt16(index * PCM16_BYTES_PER_SAMPLE, sample, true);
    }
    return output;
  }

  const sourceStep = (sourceFrameCount - 1) / (outputFrameCount - 1);
  for (let index = 0; index < outputFrameCount; index += 1) {
    const sourcePosition = index * sourceStep;
    const leftIndex = Math.floor(sourcePosition);
    const rightIndex = Math.min(leftIndex + 1, sourceFrameCount - 1);
    const fraction = sourcePosition - leftIndex;
    const interpolated =
      mono[leftIndex] + (mono[rightIndex] - mono[leftIndex]) * fraction;
    outputView.setInt16(
      index * PCM16_BYTES_PER_SAMPLE,
      clampPcm16(interpolated),
      true,
    );
  }
  return output;
}

function clampPcm16(value: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(value)));
}

export class PcmChunkAccumulator {
  private chunks: Uint8Array[] = [];
  private byteLength = 0;

  constructor(private readonly targetBytes: number) {
    if (!Number.isInteger(targetBytes) || targetBytes <= 0) {
      throw new Error("PCM segment target must be a positive integer.");
    }
  }

  append(chunk: ArrayBuffer): Uint8Array | null {
    if (!chunk.byteLength) return null;
    const copy = new Uint8Array(chunk.slice(0));
    this.chunks.push(copy);
    this.byteLength += copy.byteLength;
    if (this.byteLength < this.targetBytes) return null;
    return this.take();
  }

  flush(): Uint8Array | null {
    return this.take();
  }

  reset(): void {
    this.chunks = [];
    this.byteLength = 0;
  }

  get pendingBytes(): number {
    return this.byteLength;
  }

  private take(): Uint8Array | null {
    if (!this.byteLength) return null;
    const output = new Uint8Array(this.byteLength);
    let offset = 0;
    for (const chunk of this.chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.reset();
    return output;
  }
}
