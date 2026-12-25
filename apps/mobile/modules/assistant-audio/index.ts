import { requireNativeModule, type SharedObject } from "expo";

type CallEvents = {
  route(status: { speaker: boolean; voiceProcessing: boolean }): void;
  microphone(frame: { epoch: number; data: ArrayBuffer }): void;
  playback(status: { epoch: number; frames: number; playing: boolean }): void;
  captureRestart(reason: string): void;
  captureFailure(status: { epoch: number; reason: string }): void;
  audioFailure(reason: "route" | "restore" | "stop"): void;
};

export declare class AssistantCall extends SharedObject<CallEvents> {
  prepare(): Promise<void>;
  startCapture(epoch: number): Promise<void>;
  /** Older dev clients only support the original microphone tap. */
  startPacketCapture?(epoch: number, packetMs: number): Promise<void>;
  stopCapture(): Promise<void>;
  setSpeakerEnabled(enabled: boolean): void;
  enqueue(pcm: ArrayBuffer, continuous: boolean): void;
  finish(): void;
  /** Interrupt synchronously, returning the last confirmed 24 kHz playback frame. */
  stopPlayback(): number;
  close(): void;
}

export function createAssistantCall(): AssistantCall {
  const audio = requireNativeModule<{ AssistantCall: new () => AssistantCall }>(
    "NoQuitLingoAssistantAudio",
  );
  return new audio.AssistantCall();
}
