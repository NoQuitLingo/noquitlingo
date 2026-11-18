import { DEFAULT_NANO_VOICE, isNanoVoice, type NanoVoiceId } from "./catalog";
import { NanoEnglishFrontend, nanoInputIds } from "./english";
import {
  int64Tensor,
  throwIfNanoAborted,
  type NanoInferenceSession,
  type NanoRuntime,
} from "./runtime";
import { nanoStyle, readNanoVoices } from "./voices";

export const NANO_SAMPLE_RATE = 24_000;
const MAX_TEXT_LENGTH = 2_000;
const MAX_AUDIO_SAMPLES = NANO_SAMPLE_RATE * 300;
export interface NanoSpeechResult {
  wav: Uint8Array;
  duration: number;
}
interface ReadyEngine {
  session: NanoInferenceSession;
  frontend: NanoEnglishFrontend;
  voices: ReturnType<typeof readNanoVoices>;
}

function trimChunk(
  waveform: Float32Array,
  durations: BigInt64Array,
): Float32Array {
  const frames = Array.from(durations, Number);
  if (
    !waveform.length ||
    !frames.length ||
    frames.some((n) => !Number.isSafeInteger(n) || n < 0)
  )
    throw new Error("Nano returned invalid audio durations");
  const total = frames.reduce((a, b) => a + b, 0);
  const samplesPerFrame = Math.max(
    1,
    Math.round(waveform.length / Math.max(1, total)),
  );
  const tail = Math.max(0, frames[frames.length - 1] - 1) * samplesPerFrame;
  const end =
    tail + samplesPerFrame < waveform.length
      ? waveform.length - tail
      : waveform.length;
  const samples = new Float32Array(end);
  for (let i = 0; i < end; i++) {
    if (!Number.isFinite(waveform[i]))
      throw new Error("Nano returned invalid audio samples");
    samples[i] = Math.max(-1, Math.min(1, waveform[i]));
  }
  const fade = Math.min(120, Math.floor(end / 8));
  for (let i = 0; i < fade; i++) {
    const gain = fade > 1 ? i / (fade - 1) : 0;
    samples[i] *= gain;
    samples[end - 1 - i] *= gain;
  }
  return samples;
}

function encodeWav(chunks: readonly Float32Array[], count: number): Uint8Array {
  const bytes = new Uint8Array(44 + count * 2);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++)
      bytes[offset + i] = text.charCodeAt(i);
  };
  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, NANO_SAMPLE_RATE, true);
  view.setUint32(28, NANO_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, count * 2, true);
  let offset = 44;
  for (const chunk of chunks)
    for (const sample of chunk) {
      view.setInt16(
        offset,
        Math.round(sample < 0 ? sample * 32768 : sample * 32767),
        true,
      );
      offset += 2;
    }
  return bytes;
}

/** One shared acoustic session/style pack/frontend per platform runtime; overlapping callers queue safely. */
export class NanoSpeechEngine {
  private ready: Promise<ReadyEngine> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly runtime: NanoRuntime) {}

  async prepare(): Promise<void> {
    await this.initialize();
  }

  private initialize(): Promise<ReadyEngine> {
    this.ready ??= Promise.all([
      this.runtime.loadSession("acoustic"),
      this.runtime.loadVoices(),
      this.runtime.loadFrontend(),
      // Asset preparation caches the G2P graphs. Do not load their inference
      // sessions until an unfamiliar word actually needs the frontend fallback.
    ])
      .then(([session, voiceBytes, frontendBytes]) => ({
        session,
        voices: readNanoVoices(voiceBytes),
        frontend: new NanoEnglishFrontend(frontendBytes, this.runtime),
      }))
      .catch((error) => {
        this.ready = null;
        throw error;
      });
    return this.ready;
  }

  synthesize(
    text: string,
    voice: NanoVoiceId = DEFAULT_NANO_VOICE,
    signal?: AbortSignal,
  ): Promise<NanoSpeechResult> {
    const work = this.queue.then(async () => {
      throwIfNanoAborted(signal);
      const term = text.trim();
      if (!term) throw new Error("Pronunciation text is required");
      if (term.length > MAX_TEXT_LENGTH)
        throw new Error("Pronunciation text is too long");
      if (!isNanoVoice(voice)) throw new Error("Unsupported Nano voice");
      const { session, frontend, voices } = await this.initialize();
      throwIfNanoAborted(signal);
      const phonemes = await frontend.phonemize(term, signal).catch(() => {
        // Vendor normalization/tokenizer errors may quote input words. Keep
        // selected learning text out of platform error logs and telemetry.
        throwIfNanoAborted(signal);
        throw new Error("English pronunciation could not be prepared");
      });
      const chunks: Float32Array[] = [];
      let count = 0;
      for (const chunk of phonemes) {
        throwIfNanoAborted(signal);
        const ids = nanoInputIds(chunk);
        const output = await session.run({
          input_ids: int64Tensor(ids),
          style: {
            type: "float32",
            data: nanoStyle(voices, voice, ids.length),
            dims: [1, 256],
          },
          speed: { type: "float32", data: Float32Array.of(1), dims: [1] },
        });
        throwIfNanoAborted(signal);
        const waveform = output.waveform?.data;
        const durations = output.durations?.data;
        if (
          !(waveform instanceof Float32Array) ||
          !(durations instanceof BigInt64Array)
        )
          throw new Error("Nano returned unexpected audio outputs");
        const samples = trimChunk(waveform, durations);
        count += samples.length;
        if (count > MAX_AUDIO_SAMPLES)
          throw new Error("Pronunciation audio is too long");
        chunks.push(samples);
      }
      throwIfNanoAborted(signal);
      return {
        wav: encodeWav(chunks, count),
        duration: count / NANO_SAMPLE_RATE,
      };
    });
    this.queue = work.catch(() => undefined);
    return work;
  }
}
