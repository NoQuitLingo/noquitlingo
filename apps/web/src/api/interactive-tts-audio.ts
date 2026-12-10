export interface InteractivePcmPlayer {
  resume: () => Promise<void>;
  enqueue: (chunk: ArrayBuffer) => void;
  stop: () => void;
  close: () => Promise<void>;
}

type AudioContextFactory = () => AudioContext;

function defaultAudioContextFactory(): AudioContext {
  const AudioContextCtor =
    window.AudioContext ||
    (
      window as Window & {
        webkitAudioContext?: typeof AudioContext;
      }
    ).webkitAudioContext;
  if (!AudioContextCtor) {
    throw new Error("Web Audio is not supported by this browser.");
  }
  try {
    return new AudioContextCtor({ sampleRate: 24_000 });
  } catch {
    return new AudioContextCtor();
  }
}

export class Pcm16StreamPlayer implements InteractivePcmPlayer {
  private context: AudioContext | null = null;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private generation = 0;

  constructor(
    private readonly createContext: AudioContextFactory = defaultAudioContextFactory,
  ) {}

  async resume(): Promise<void> {
    const context = this.ensureContext();
    if (context.state === "suspended") await context.resume();
  }

  get playing(): boolean { return this.sources.size > 0; }

  enqueue(chunk: ArrayBuffer): void {
    if (!chunk.byteLength || chunk.byteLength % 2 !== 0) return;
    const context = this.ensureContext();
    const sampleCount = chunk.byteLength / 2;
    const samples = new Float32Array(sampleCount);
    const view = new DataView(chunk);
    for (let index = 0; index < sampleCount; index += 1) {
      samples[index] = view.getInt16(index * 2, true) / 32_768;
    }

    const buffer = context.createBuffer(1, sampleCount, 24_000);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const generation = this.generation;
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
      if (generation !== this.generation) return;
    };
    this.sources.add(source);
    const startTime = Math.max(context.currentTime, this.nextStartTime);
    source.start(startTime);
    this.nextStartTime = startTime + buffer.duration;
  }

  stop(): void {
    this.generation += 1;
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // A source that has already ended is safe to discard.
      }
      source.disconnect();
    }
    this.sources.clear();
    this.nextStartTime = this.context?.currentTime ?? 0;
  }

  async close(): Promise<void> {
    this.stop();
    const context = this.context;
    this.context = null;
    if (context && context.state !== "closed") await context.close();
  }

  private ensureContext(): AudioContext {
    if (!this.context || this.context.state === "closed") {
      this.context = this.createContext();
      this.nextStartTime = this.context.currentTime;
    }
    return this.context;
  }
}
