export type RealtimeVoiceAudioMode = "output" | "capture" | "duplex";

export interface RealtimeVoiceAudioCallbacks {
  onInputPcm?: (pcm16: ArrayBuffer) => void;
  onPlaybackChange?: (playing: boolean) => void;
  onError?: (error: Error) => void;
}

export interface RealtimeVoiceAudioSession {
  prepare(): Promise<void>;
  startCapture(): Promise<void>;
  enqueueOutput(pcm16: ArrayBuffer): void;
  finishOutput(): void;
  clearOutput(): void;
  close(): Promise<void>;
}

export function isValidPcm16Frame(pcm16: ArrayBuffer): boolean {
  return pcm16.byteLength > 0 && pcm16.byteLength % 2 === 0;
}

export function unsupportedCaptureError(): Error {
  return new Error("This realtime audio adapter does not support capture.");
}
