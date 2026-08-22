import {
  type RealtimeVoiceAudioCallbacks,
  type RealtimeVoiceAudioSession,
  isValidPcm16Frame,
} from "../RealtimeVoiceAudioSession";

export class FakeRealtimeVoiceAudioSession implements RealtimeVoiceAudioSession {
  readonly output: ArrayBuffer[] = [];
  clearCount = 0;
  finishCount = 0;
  prepareCount = 0;
  captureStarted = false;
  closed = false;

  constructor(private readonly callbacks: RealtimeVoiceAudioCallbacks = {}) {}

  async prepare(): Promise<void> {
    if (this.closed) throw new Error("The realtime audio session is closed.");
    this.prepareCount += 1;
  }

  async startCapture(): Promise<void> {
    if (this.closed) throw new Error("The realtime audio session is closed.");
    this.captureStarted = true;
  }

  enqueueOutput(pcm16: ArrayBuffer): void {
    if (this.closed || !isValidPcm16Frame(pcm16)) return;
    this.output.push(pcm16.slice(0));
    this.callbacks.onPlaybackChange?.(true);
  }

  finishOutput(): void {
    if (this.closed) return;
    this.finishCount += 1;
    this.callbacks.onPlaybackChange?.(false);
  }

  clearOutput(): void {
    if (this.closed) return;
    this.clearCount += 1;
    this.output.length = 0;
    this.callbacks.onPlaybackChange?.(false);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.clearOutput();
    this.captureStarted = false;
    this.closed = true;
  }

  emitInput(pcm16: ArrayBuffer): void {
    if (this.closed || !this.captureStarted || !isValidPcm16Frame(pcm16)) {
      return;
    }
    this.callbacks.onInputPcm?.(pcm16.slice(0));
  }

  fail(error: Error): void {
    if (!this.closed) this.callbacks.onError?.(error);
  }
}
