import {
  AudioManager,
  AudioContext,
  AudioRecorder,
  type AudioBuffer,
  type AudioBufferQueueSourceNode,
} from "react-native-audio-api";

import {
  type RealtimeVoiceAudioCallbacks,
  type RealtimeVoiceAudioMode,
  type RealtimeVoiceAudioSession,
  isValidPcm16Frame,
  unsupportedCaptureError,
} from "./RealtimeVoiceAudioSession";
import {
  CONVERSATION_INPUT_SAMPLE_RATE_HZ,
  PCM16_BYTES_PER_SAMPLE,
  VOICE_OUTPUT_SAMPLE_RATE_HZ,
  normalizePcm16Mono,
} from "./pcmAudio";

type SessionState = "idle" | "preparing" | "ready" | "closed";

const CAPTURE_BUFFER_FRAMES = 1_280;

export function convertPcm16LeToFloat32(
  pcm16: ArrayBuffer,
): Float32Array<ArrayBuffer> {
  if (!isValidPcm16Frame(pcm16)) return new Float32Array(0);

  const input = new DataView(pcm16);
  const output = new Float32Array(pcm16.byteLength / PCM16_BYTES_PER_SAMPLE);
  for (let index = 0; index < output.length; index += 1) {
    output[index] =
      input.getInt16(index * PCM16_BYTES_PER_SAMPLE, true) / 32768;
  }
  return output;
}

export function convertAudioBufferToCanonicalPcm16(
  buffer: AudioBuffer,
  numFrames: number,
): ArrayBuffer {
  const frameCount = Math.min(buffer.length, Math.max(0, numFrames));
  if (!frameCount || !buffer.numberOfChannels || !buffer.sampleRate) {
    return new ArrayBuffer(0);
  }

  const channels = Array.from(
    { length: buffer.numberOfChannels },
    (_, channel) => buffer.getChannelData(channel),
  );
  const pcm16 = new ArrayBuffer(frameCount * PCM16_BYTES_PER_SAMPLE);
  const view = new DataView(pcm16);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let mixed = 0;
    for (const channel of channels) mixed += channel[frame] ?? 0;
    mixed = Math.max(-1, Math.min(1, mixed / channels.length));
    const sample = Math.round(mixed < 0 ? mixed * 32768 : mixed * 32767);
    view.setInt16(frame * PCM16_BYTES_PER_SAMPLE, sample, true);
  }

  return normalizePcm16Mono(
    pcm16,
    buffer.sampleRate,
    1,
    CONVERSATION_INPUT_SAMPLE_RATE_HZ,
  );
}

/**
 * Voice Lab spike for direct Protocol V1 PCM capture and playback through
 * RNAA. It remains opt-in and is not used by the learner-facing voice route.
 */
export class RnaaRealtimeVoiceAudioSession implements RealtimeVoiceAudioSession {
  private context: AudioContext | null = null;
  private queue: AudioBufferQueueSourceNode | null = null;
  private recorder: AudioRecorder | null = null;
  private state: SessionState = "idle";
  private preparePromise: Promise<void> | null = null;
  private closePromise: Promise<void> | null = null;
  private readonly pendingBufferIds = new Set<string>();
  private playing = false;

  constructor(
    private readonly callbacks: RealtimeVoiceAudioCallbacks = {},
    private readonly mode: RealtimeVoiceAudioMode = "output",
  ) {}

  prepare(): Promise<void> {
    if (this.state === "closed") {
      return Promise.reject(new Error("The realtime audio session is closed."));
    }
    if (this.state === "ready") return Promise.resolve();
    if (this.preparePromise) return this.preparePromise;

    this.state = "preparing";
    this.preparePromise = this.initialize();
    return this.preparePromise;
  }

  async startCapture(): Promise<void> {
    if (this.mode === "output") throw unsupportedCaptureError();
    if (this.state !== "ready" || !this.recorder) {
      throw new Error("The RNAA capture session is not prepared.");
    }
    if (this.recorder.isRecording()) return;

    const result = await this.recorder.start();
    if (result.status === "error") throw new Error(result.message);
  }

  enqueueOutput(pcm16: ArrayBuffer): void {
    if (
      this.state === "closed" ||
      this.mode === "capture" ||
      !isValidPcm16Frame(pcm16)
    ) {
      return;
    }
    if (this.state !== "ready" || !this.context || !this.queue) {
      this.reportError(new Error("The RNAA output session is not prepared."));
      return;
    }

    try {
      const samples = convertPcm16LeToFloat32(pcm16);
      const buffer = this.context.createBuffer(
        1,
        samples.length,
        VOICE_OUTPUT_SAMPLE_RATE_HZ,
      );
      buffer.copyToChannel(samples, 0);
      const bufferId = this.queue.enqueueBuffer(buffer);
      this.pendingBufferIds.add(bufferId);
      this.setPlaying(true);
    } catch (error) {
      this.reportError(asError(error));
    }
  }

  finishOutput(): void {
    // The queue's buffer-ended events determine when the final PCM has played.
  }

  clearOutput(): void {
    if (this.state === "closed") return;
    try {
      this.queue?.clearBuffers();
    } catch (error) {
      this.reportError(asError(error));
    }
    this.pendingBufferIds.clear();
    this.setPlaying(false);
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = this.dispose();
    return this.closePromise;
  }

  private async initialize(): Promise<void> {
    try {
      this.configureAudioSession();
      AudioManager.observeAudioInterruptions(
        this.mode === "output" ? "gainTransient" : "gain",
      );

      if (this.mode !== "capture") await this.initializeOutput();
      if (this.mode !== "output") this.initializeCapture();

      if (this.state === "closed") {
        await this.disposeInitializedResources();
        return;
      }
      this.state = "ready";
    } catch (error) {
      await this.disposeFailedInitialization();
      throw asError(error);
    } finally {
      this.preparePromise = null;
    }
  }

  private async initializeOutput(): Promise<void> {
    // RNAA 0.13.3's queue consumes one input sample per context frame; it
    // does not resample AudioBuffers whose rate differs from the context.
    const context = new AudioContext({
      sampleRate: VOICE_OUTPUT_SAMPLE_RATE_HZ,
    });
    const queue = context.createBufferQueueSource();
    this.context = context;
    this.queue = queue;
    queue.onBufferEnded = ({ bufferId }) => {
      if (this.state === "closed") return;
      if (!this.pendingBufferIds.delete(bufferId)) return;
      if (this.pendingBufferIds.size === 0) this.setPlaying(false);
    };
    queue.connect(context.destination);
    // RNAA 0.13.3 defaults its queue offset to -1, then rejects that value.
    queue.start(0, 0);
    await context.resume();
  }

  private initializeCapture(): void {
    const recorder = new AudioRecorder();
    this.recorder = recorder;
    recorder.onError(({ message }) => this.reportError(new Error(message)));
    const result = recorder.onAudioReady(
      {
        sampleRate: CONVERSATION_INPUT_SAMPLE_RATE_HZ,
        bufferLength: CAPTURE_BUFFER_FRAMES,
        channelCount: 1,
      },
      ({ buffer, numFrames }) => {
        if (this.state !== "ready") return;
        const pcm16 = convertAudioBufferToCanonicalPcm16(buffer, numFrames);
        if (pcm16.byteLength) this.callbacks.onInputPcm?.(pcm16);
      },
    );
    if (result.status === "error") throw new Error(result.message);
  }

  private configureAudioSession(): void {
    if (this.mode === "duplex") {
      AudioManager.setAudioSessionOptions({
        iosCategory: "playAndRecord",
        iosMode: "voiceChat",
        iosOptions: ["allowBluetoothHFP", "defaultToSpeaker"],
      });
    } else if (this.mode === "capture") {
      AudioManager.setAudioSessionOptions({
        iosCategory: "record",
        iosMode: "measurement",
        iosOptions: [],
      });
    }
  }

  private async disposeFailedInitialization(): Promise<void> {
    await this.disposeInitializedResources();
    if (this.state !== "closed") this.state = "idle";
  }

  private async dispose(): Promise<void> {
    if (this.state === "closed") return;
    this.state = "closed";
    this.pendingBufferIds.clear();
    this.setPlaying(false);

    await this.disposeInitializedResources();
  }

  private async disposeInitializedResources(): Promise<void> {
    const recorder = this.recorder;
    const queue = this.queue;
    const context = this.context;
    this.recorder = null;
    this.queue = null;
    this.context = null;

    if (recorder) {
      recorder.clearOnAudioReady();
      recorder.clearOnError();
      if (recorder.isRecording()) await recorder.stop();
    }
    if (queue) {
      queue.onBufferEnded = null;
      queue.clearBuffers();
      queue.stop();
      queue.disconnect();
    }
    if (context && context.state !== "closed") await context.close();
    AudioManager.observeAudioInterruptions(false);
    if (this.mode !== "output") {
      AudioManager.setAudioSessionOptions({
        iosCategory: "playback",
        iosMode: "default",
        iosOptions: [],
      });
    }
  }

  private setPlaying(playing: boolean): void {
    if (playing === this.playing) return;
    this.playing = playing;
    this.callbacks.onPlaybackChange?.(playing);
  }

  private reportError(error: Error): void {
    if (this.state !== "closed") this.callbacks.onError?.(error);
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
