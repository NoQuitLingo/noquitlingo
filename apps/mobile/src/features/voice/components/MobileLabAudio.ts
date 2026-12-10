import { AudioModule, getRecordingPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync, type AudioStream } from "expo-audio";
import { AppState, Platform } from "react-native";
import type { MediaPort } from "@lumoralingo/shared/assistant";
import { normalizePcm16Mono } from "../../../services/voice/pcmAudio";
import { MobilePcmStreamPlayer } from "../../../services/voice/MobilePcmStreamPlayer";

// Audio mode is device-wide. An old mic must finish releasing it before a new session starts.
let audioChanges = Promise.resolve();
function changeAudio(work: () => Promise<void>) {
  const next = audioChanges.then(work);
  audioChanges = next.catch(() => {});
  return next;
}

export class MobileLabAudio implements MediaPort {
  private player?: MobilePcmStreamPlayer;
  private speakerPlaying = false;
  playing() { return this.speakerPlaying; }
  private recording?: AudioStream;
  private buffers?: { remove(): void };
  private permissionTimer?: ReturnType<typeof setInterval>;
  private generation = 0;

  prepare() {
    const player: MobilePcmStreamPlayer = new MobilePcmStreamPlayer({segmentDurationMs:600,
      startupBufferMs:Platform.OS === "android" ? 1200 : 0,
      onPlaybackChange:playing => { if (this.player === player) this.speakerPlaying = playing; } });
    this.player = player;
    // Prepare output only. The controller requests capture after the initial session is ready.
    return changeAudio(async () => { if (this.player === player) await player.prepare(); });
  }
  output(data: ArrayBuffer) { this.player?.enqueue(data); }
  flush() { this.player?.finish(); }
  silence() { this.player?.stop(); }

  async capture(send: (pcm: ArrayBuffer) => void, revoke: () => void) {
    this.releaseCapture();
    const generation = this.generation;
    const permission = await requestRecordingPermissionsAsync();
    if (generation !== this.generation) return;
    if (!permission.granted) throw Error("microphone_denied");
    await changeAudio(async () => {
      if (generation !== this.generation) return;
      const stream = new AudioModule.AudioStream({sampleRate:16000, channels:1, encoding:"int16"});
      this.recording = stream;
      this.buffers = stream.addListener("audioStreamBuffer", buffer => {
        if (this.generation !== generation || AppState.currentState !== "active") return;
        const pcm = normalizePcm16Mono(buffer.data, buffer.sampleRate, buffer.channels);
        if (pcm.byteLength) send(pcm);
      });
      await setAudioModeAsync({allowsRecording:true, playsInSilentMode:true, shouldPlayInBackground:false,
        shouldRouteThroughEarpiece:false, shouldUseVoiceCommunicationAndroid:Platform.OS === "android"});
      if (this.generation !== generation) return;
      await stream.start();
      if (this.generation !== generation) return;
      this.permissionTimer = setInterval(() => {
        void getRecordingPermissionsAsync().then(p => { if (this.generation === generation && !p.granted) revoke(); }, () => { if (this.generation === generation) revoke(); });
      }, 500);
    });
  }

  releaseCapture() {
    this.generation++;
    clearInterval(this.permissionTimer);
    this.buffers?.remove(); this.buffers = undefined;
    const stream = this.recording; this.recording = undefined;
    if (!stream) return;
    void changeAudio(async () => {
      try { stream.stop(); }
      finally {
        try { stream.release(); }
        finally { await setAudioModeAsync({allowsRecording:false, playsInSilentMode:true, shouldUseVoiceCommunicationAndroid:false}); }
      }
    }).catch(() => {});
  }
  close() {
    this.releaseCapture();
    const player = this.player; this.player = undefined; this.speakerPlaying = false;
    if (player) { player.stop(); void changeAudio(() => player.close()).catch(() => {}); }
  }
}
