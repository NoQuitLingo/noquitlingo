import { MobilePcmStreamPlayer } from "./MobilePcmStreamPlayer";
import {
  type RealtimeVoiceAudioCallbacks,
  type RealtimeVoiceAudioMode,
  type RealtimeVoiceAudioSession,
  unsupportedCaptureError,
} from "./RealtimeVoiceAudioSession";

/**
 * Temporary adapter for comparing the working Expo/WAV path with direct PCM in
 * Voice Lab. It is not the target realtime implementation.
 */
export class ExpoWavRealtimeVoiceAudioSession implements RealtimeVoiceAudioSession {
  private readonly player: MobilePcmStreamPlayer;

  constructor(
    callbacks: RealtimeVoiceAudioCallbacks = {},
    mode: RealtimeVoiceAudioMode = "output",
  ) {
    this.player = new MobilePcmStreamPlayer({
      duplex: mode === "duplex",
      onError: callbacks.onError,
      onPlaybackChange: callbacks.onPlaybackChange,
    });
  }

  prepare(): Promise<void> {
    return this.player.prepare();
  }

  async startCapture(): Promise<void> {
    throw unsupportedCaptureError();
  }

  enqueueOutput(pcm16: ArrayBuffer): void {
    this.player.enqueue(pcm16);
  }

  finishOutput(): void {
    this.player.finish();
  }

  clearOutput(): void {
    this.player.stop();
  }

  async close(): Promise<void> {
    await this.player.close();
  }
}
