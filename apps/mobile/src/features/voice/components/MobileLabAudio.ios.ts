import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from "expo-audio";
import { AppState } from "react-native";
import type { MediaPort } from "@noquitlingo/shared/assistant";
import { AssistantPlaybackState } from "./AssistantPlaybackState";
import {
  createAssistantCall,
  type AssistantCall,
} from "../../../../modules/assistant-audio";
import {
  PCM16_BYTES_PER_SAMPLE,
  VOICE_OUTPUT_SAMPLE_RATE_HZ,
} from "../../../services/voice/pcmAudio";

export const usesLabSpeakerphone = true;

// The audio session is device-wide. Finish retiring the old call before starting another.
let audioChanges = Promise.resolve();
function changeAudio(work: () => Promise<void>) {
  const next = audioChanges.then(work);
  audioChanges = next.catch(() => {});
  return next;
}

interface Item {
  id: string;
  start: number;
  end: number;
  onDrained: (id: string, playedMs: number) => void;
}

function playedMs(item: Item, through: number) {
  const frames = Math.max(0, Math.min(item.end, through) - item.start);
  return Math.floor((frames * 1000) / VOICE_OUTPUT_SAMPLE_RATE_HZ);
}

export class MobileLabAudio implements MediaPort {
  speakerphone = false;
  private call?: AssistantCall;
  private permissionTimer?: ReturnType<typeof setInterval>;
  private captureEpoch = 0;
  private detachInput?: () => void;
  private playbackEpoch = 0;
  readonly playback = new AssistantPlaybackState();
  private submitted = 0;
  private heard = 0;
  private items: Item[] = [];
  // undefined: untracked playback; null: discard trailing bytes until a new item.
  private current?: Item | null;

  constructor(
    private readonly onSpeakerChange: (speaker: boolean | null) => void,
  ) {}

  async requestMicrophonePermission() {
    return (await requestRecordingPermissionsAsync()).granted;
  }

  prepare(onOutputError?: () => void) {
    const call = createAssistantCall();
    this.call = call;
    this.playbackEpoch = 0;
    call.addListener("route", ({ speaker, voiceProcessing }) => {
      if (this.call !== call) return;
      this.speakerphone = speaker && voiceProcessing;
      this.onSpeakerChange(speaker);
    });
    call.addListener("audioFailure", () => {
      if (this.call === call) onOutputError?.();
    });
    call.addListener("playback", ({ epoch, frames, playing }) => {
      if (this.call !== call || epoch !== this.playbackEpoch) return;
      this.playback.set(playing);
      this.heard = Math.max(this.heard, frames);
      this.drain();
    });
    return changeAudio(async () => {
      if (this.call !== call) return;
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: true,
      });
      if (this.call === call) await call.prepare();
    });
  }

  setSpeakerEnabled(enabled: boolean) {
    if (!this.call) throw Error("speaker_unavailable");
    this.call.setSpeakerEnabled(enabled);
  }

  async capture(
    send: (pcm: ArrayBuffer) => void,
    revoke: (reason?: "capture") => void,
    packetMs?: number,
  ) {
    this.releaseCapture();
    const epoch = this.captureEpoch;
    const call = this.call;
    const permission = await getRecordingPermissionsAsync();
    if (epoch !== this.captureEpoch) return;
    if (!call || !permission.granted) throw Error("microphone_denied");
    const firstFrame = new Promise<void>((resolve) => {
      const input = call.addListener("microphone", (frame) => {
        if (
          this.call !== call ||
          frame.epoch !== epoch ||
          epoch !== this.captureEpoch ||
          AppState.currentState !== "active" ||
          !frame.data.byteLength
        )
          return;
        send(frame.data);
        resolve();
      });
      const failure = call.addListener("captureFailure", (event) => {
        if (event.epoch === epoch && epoch === this.captureEpoch)
          revoke("capture");
      });
      this.detachInput = () => {
        input.remove();
        failure.remove();
        resolve(); // A cancelled start is discarded by the controller's epoch check.
      };
    });
    await changeAudio(async () => {
      if (epoch !== this.captureEpoch || this.call !== call) return;
      if (AppState.currentState !== "active")
        throw Error("call_not_foreground");
      if (packetMs && call.startPacketCapture) {
        await call.startPacketCapture(epoch, packetMs);
      } else {
        await call.startCapture(epoch);
      }
      if (epoch !== this.captureEpoch) return;
      this.permissionTimer = setInterval(() => {
        void getRecordingPermissionsAsync().then(
          (p) => {
            if (epoch === this.captureEpoch && !p.granted) revoke();
          },
          () => {
            if (epoch === this.captureEpoch) revoke();
          },
        );
      }, 500);
    });
    // Don't hold the serial audio queue while waiting: stop and close must still run.
    await firstFrame;
  }

  releaseCapture() {
    this.captureEpoch++;
    clearInterval(this.permissionTimer);
    if (!this.detachInput) return;
    this.detachInput();
    this.detachInput = undefined;
    const call = this.call;
    void changeAudio(async () => {
      if (call && this.call === call) await call.stopCapture();
    }).catch(() => {}); // A native graph failure also emits audioFailure.
  }

  playing() {
    return this.playback.get();
  }

  beginPlaybackItem(id: string, onDrained: Item["onDrained"]) {
    if (this.current?.id === id) return;
    if (this.current) this.flush();
    this.current = {
      id,
      start: this.submitted,
      end: this.submitted,
      onDrained,
    };
    this.items.push(this.current);
  }

  output(data: ArrayBuffer, continuous = false) {
    if (
      !this.call ||
      this.current === null ||
      !data.byteLength ||
      data.byteLength % PCM16_BYTES_PER_SAMPLE
    )
      return;
    this.call.enqueue(data, continuous);
    if (this.current) {
      this.submitted += data.byteLength / PCM16_BYTES_PER_SAMPLE;
      this.current.end = this.submitted;
    }
  }

  flush() {
    this.call?.finish();
    if (this.current) this.current = null;
    this.drain();
  }

  private drain() {
    while (this.items.length) {
      const item = this.items[0];
      if (item === this.current || item.end > this.heard) break;
      this.items.shift();
      item.onDrained(item.id, playedMs(item, this.heard));
    }
  }

  interruptPlayback() {
    // The last native receipt may not have reached JS at the time of interruption.
    this.stopOutput();
    this.drain();
    const positions = this.items.map((item) => ({
      id: item.id,
      playedMs: playedMs(item, this.heard),
    }));
    this.resetItems(null);
    return positions;
  }

  private stopOutput() {
    this.heard = this.call?.stopPlayback() ?? this.heard;
    this.playbackEpoch++;
    this.playback.set(false);
  }

  private resetItems(next: null | undefined) {
    this.items = [];
    this.current = next;
    this.submitted = this.heard = 0;
  }

  silence() {
    this.stopOutput();
    this.resetItems(undefined);
  }

  close() {
    this.releaseCapture();
    const call = this.call;
    if (!call) return;
    this.silence();
    this.call = undefined;
    this.speakerphone = false;
    this.onSpeakerChange(null);
    void changeAudio(async () => {
      call.close();
      call.release();
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: false,
      });
    }).catch(() => {});
  }
}
