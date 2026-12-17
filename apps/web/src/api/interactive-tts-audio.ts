export interface InteractivePcmPlayer {
  resume: () => Promise<void>;
  enqueue: (chunk: ArrayBuffer) => void;
  stop: () => void;
  close: () => Promise<void>;
}

type AudioContextFactory = () => AudioContext;

const SAMPLE_RATE = 24_000;
const MAX_LIVE_SAMPLES = SAMPLE_RATE; // One second, even if the audio clock stalls.
const MAX_LIVE_SOURCES = 128;

interface PlaybackItem {
  id: string;
  onDrained: (id: string, playedMs: number) => void;
  samples: number;
  playedSamples: number;
}

interface ScheduledBuffer {
  item: PlaybackItem;
  startTime: number;
  samples: number;
}

function playedMs(item: PlaybackItem): number {
  // Allow for floating-point error when subtracting two AudioContext times.
  return Math.floor((item.playedSamples * 1_000) / SAMPLE_RATE + 1e-7);
}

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
    return new AudioContextCtor({ sampleRate: SAMPLE_RATE });
  } catch {
    return new AudioContextCtor();
  }
}

export class Pcm16StreamPlayer implements InteractivePcmPlayer {
  private context: AudioContext | null = null;
  private readonly sources = new Map<
    AudioBufferSourceNode,
    ScheduledBuffer | undefined
  >();
  private readonly items = new Set<PlaybackItem>();
  // undefined: ordinary PCM; null: sealed input waiting for the next item.
  private inputItem?: PlaybackItem | null;
  private nextStartTime = 0;
  private readonly playbackListeners = new Set<() => void>();

  subscribePlaying = (notify: () => void) => {
    this.playbackListeners.add(notify);
    return () => {
      this.playbackListeners.delete(notify);
    };
  };

  private playbackChanged() {
    for (const notify of this.playbackListeners) notify();
  }

  constructor(
    private readonly createContext: AudioContextFactory = defaultAudioContextFactory,
  ) {}

  async resume(): Promise<void> {
    const context = this.ensureContext();
    if (context.state === "suspended") await context.resume();
  }

  get playing(): boolean {
    return this.sources.size > 0;
  }

  beginPlaybackItem(id: string, onDrained: PlaybackItem["onDrained"]): void {
    if (this.inputItem?.id === id) return;
    this.finish();
    this.inputItem = { id, onDrained, samples: 0, playedSamples: 0 };
    this.items.add(this.inputItem);
  }

  finish(): void {
    const item = this.inputItem;
    if (!item) return;
    this.inputItem = null;
    this.drainIfComplete(item);
  }

  private drainIfComplete(item: PlaybackItem): void {
    // A gap between chunks is not the end of an item.
    if (item === this.inputItem || item.playedSamples < item.samples) return;
    if (this.items.delete(item)) item.onDrained(item.id, playedMs(item));
  }

  enqueue(chunk: ArrayBuffer, continuous = false): void {
    if (this.inputItem === null || !chunk.byteLength || chunk.byteLength % 2)
      return;
    const live = continuous && !this.inputItem;
    // The server sends only whole PCM16 samples, including at the live edge.
    const offset = live
      ? Math.max(0, chunk.byteLength - MAX_LIVE_SAMPLES * 2)
      : 0;
    const bytes = new Uint8Array(chunk, offset);
    const context = this.ensureContext();
    const sampleCount = bytes.length / 2;
    if (live) {
      const now = context.currentTime;
      const limit = now + MAX_LIVE_SAMPLES / SAMPLE_RATE;
      const end = this.nextStartTime + sampleCount / SAMPLE_RATE;
      // Preserve pauses on the audio clock without scheduling silent nodes.
      if (!bytes.some(Boolean)) {
        if (this.sources.size && this.nextStartTime > now)
          this.nextStartTime = Math.min(end, limit);
        return;
      }
      if (
        end > limit + 1 / SAMPLE_RATE ||
        this.sources.size >= MAX_LIVE_SOURCES
      )
        this.clearSchedule();
      // Give a new burst a small jitter cushion, without moving an active clock.
      if (this.nextStartTime <= now)
        this.nextStartTime =
          now + Math.min(0.08, (MAX_LIVE_SAMPLES - sampleCount) / SAMPLE_RATE);
    }

    const buffer = context.createBuffer(1, sampleCount, SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (let index = 0; index < sampleCount; index += 1) {
      samples[index] = view.getInt16(index * 2, true) / 32_768;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const item = this.inputItem;
    source.onended = () => {
      if (!this.sources.delete(source)) return; // stopped or already accounted for
      source.disconnect();
      if (!this.playing) this.playbackChanged();
      if (item) {
        item.playedSamples += sampleCount;
        this.drainIfComplete(item);
      }
    };
    const startTime = Math.max(context.currentTime, this.nextStartTime);
    source.start(startTime);
    this.sources.set(source, item && { item, startTime, samples: sampleCount });
    if (item) item.samples += sampleCount;
    this.nextStartTime = startTime + buffer.duration;
    if (this.sources.size === 1) this.playbackChanged();
  }

  interruptPlayback(): { id: string; playedMs: number }[] {
    const now = this.context?.currentTime ?? 0;
    // Account for each scheduled interval separately: underruns are not speech,
    // and the audio clock can pass a buffer's end before JS receives onended.
    for (const buffer of this.sources.values()) {
      if (!buffer) continue;
      const { item, startTime, samples } = buffer;
      if (!Number.isFinite(now) || now <= startTime) continue;
      item.playedSamples +=
        now >= startTime + samples / SAMPLE_RATE
          ? samples
          : (now - startTime) * SAMPLE_RATE;
    }
    try {
      for (const item of this.items) this.drainIfComplete(item);
      return Array.from(this.items, (item) => ({
        id: item.id,
        playedMs: playedMs(item),
      }));
    } finally {
      this.stop();
      this.inputItem = null; // Ignore trailing PCM until the next item marker.
    }
  }

  stop(): void {
    this.inputItem = undefined;
    this.items.clear();
    this.clearSchedule();
  }

  private clearSchedule(): void {
    for (const source of this.sources.keys()) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // A source that has already ended is safe to discard.
      }
      source.disconnect();
    }
    const wasPlaying = this.playing;
    this.sources.clear();
    this.nextStartTime = this.context?.currentTime ?? 0;
    if (wasPlaying) this.playbackChanged();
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
