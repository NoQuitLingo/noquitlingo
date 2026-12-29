import {
  AudioModule,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioStream,
} from "expo-audio";
import { AppState, Platform } from "react-native";
import type { MediaPort } from "@noquitlingo/shared/assistant";
import { getLocalDataRuntime } from "@noquitlingo/shared/local-data";
import { continuousPlaybackClass } from "../../../../modules/assistant-audio";
import { AssistantPlaybackState } from "./AssistantPlaybackState";
import type { LiveAssistantDiagnostics } from "../liveAssistantDiagnostics";
import {
  CONVERSATION_INPUT_SAMPLE_RATE_HZ,
  normalizePcm16Mono,
  PCM16_BYTES_PER_SAMPLE,
} from "../../../services/voice/pcmAudio";
import { MobilePcmStreamPlayer } from "../../../services/voice/MobilePcmStreamPlayer";
import { compactAudio } from "../../../services/voice/compactAudio";

// iOS supplies its own full-duplex adapter in MobileLabAudio.ios.ts.
export const usesLabSpeakerphone = Platform.OS === "android";

const MAX_MIC_BACKLOG_MS = 600;
const INPUT_BYTES_PER_MS =
  (CONVERSATION_INPUT_SAMPLE_RATE_HZ * PCM16_BYTES_PER_SAMPLE) / 1_000;

type RoutedAudioStream = AudioStream & {
  setSpeakerEnabled?(enabled: boolean): void;
};

// Audio mode is device-wide. An old mic must finish releasing it before a new session starts.
let audioChanges = Promise.resolve();
function changeAudio(work: () => Promise<void>) {
  const next = audioChanges.then(work);
  audioChanges = next.catch(() => {});
  return next;
}

export class MobileLabAudio implements MediaPort {
  readonly compactAudio = usesLabSpeakerphone ? compactAudio : undefined;
  speakerphone?: boolean;
  diagnostics?: LiveAssistantDiagnostics;
  private player?: MobilePcmStreamPlayer;
  private resumePreparation?: () => void;
  readonly playback = new AssistantPlaybackState();
  playing() {
    return this.playback.get();
  }
  private recording?: RoutedAudioStream;
  private buffers?: { remove(): void };
  private routeStatus?: { remove(): void };
  private permissionTimer?: ReturnType<typeof setInterval>;
  private generation = 0;

  constructor(
    private readonly onSpeakerChange: (speaker: boolean | null) => void,
  ) {}

  requestMicrophonePermission = usesLabSpeakerphone
    ? async () => {
        const permission = await requestRecordingPermissionsAsync();
        // Android pauses the host for its permission dialog. Never connect from the background.
        if (Platform.OS === "android" && AppState.currentState !== "active")
          throw Error("call_not_foreground");
        return permission.granted;
      }
    : undefined;

  setSpeakerEnabled(enabled: boolean) {
    const stream = this.recording;
    if (!stream?.setSpeakerEnabled) throw Error("speaker_unavailable");
    stream.setSpeakerEnabled(enabled);
  }

  prepare(onOutputError?: () => void) {
    // Keep the hold across mic mute, permission dialogs and socket reattachment.
    if (usesLabSpeakerphone)
      this.resumePreparation ??=
        getLocalDataRuntime()?.deferNetworkPreparation();
    if (
      usesLabSpeakerphone &&
      process.env.EXPO_PUBLIC_PREVIEW_DIAGNOSTICS === "true"
    ) {
      const { LiveAssistantDiagnostics } =
        require("../liveAssistantDiagnostics") as typeof import("../liveAssistantDiagnostics");
      this.diagnostics = new LiveAssistantDiagnostics(!!this.resumePreparation);
    }
    const player: MobilePcmStreamPlayer = new MobilePcmStreamPlayer({
      diagnostics: this.diagnostics,
      continuousPlayer: usesLabSpeakerphone
        ? continuousPlaybackClass()
        : undefined,
      duplex: usesLabSpeakerphone,
      preferEarpiece: usesLabSpeakerphone,
      segmentDurationMs: 600,
      startupBufferMs: Platform.OS === "android" ? 1200 : 0,
      onError: () => {
        if (this.player === player) onOutputError?.();
      },
      onPlaybackChange: (playing) => {
        if (this.player === player) this.playback.set(playing);
      },
    });
    this.player = player;
    // Prepare output only. The controller requests capture after the initial session is ready.
    return changeAudio(async () => {
      if (this.player === player) await player.prepare();
    });
  }
  output(data: ArrayBuffer, continuous?: boolean) {
    if (this.diagnostics && this.player) {
      this.diagnostics.stats.player_ms += data.byteLength / 48;
      if (new Uint8Array(data).some(Boolean))
        this.diagnostics.stats.nonzero_packets++;
    }
    this.player?.enqueue(data, continuous);
  }
  beginPlaybackItem(
    id: string,
    onDrained: (id: string, playedMs: number) => void,
  ): void {
    this.player?.beginPlaybackItem(id, onDrained);
  }
  interruptPlayback(): { id: string; playedMs: number }[] {
    return this.player?.interruptPlayback() ?? [];
  }
  flush() {
    this.player?.finish();
  }
  silence() {
    this.player?.stop();
  }

  async capture(
    send: (pcm: ArrayBuffer) => void,
    revoke: () => void,
    packetMs?: number,
  ) {
    this.releaseCapture();
    const generation = this.generation;
    const permission = usesLabSpeakerphone
      ? await getRecordingPermissionsAsync()
      : await requestRecordingPermissionsAsync();
    if (generation !== this.generation) return;
    if (!permission.granted) throw Error("microphone_denied");
    await changeAudio(async () => {
      if (generation !== this.generation) return;
      const stream = new AudioModule.AudioStream({
        sampleRate: CONVERSATION_INPUT_SAMPLE_RATE_HZ,
        channels: 1,
        encoding: "int16",
        ...(packetMs && { androidReadDurationMs: packetMs }),
      });
      this.recording = stream;
      let streamOriginMs = Infinity;
      let sentThroughMs = 0;
      this.buffers = stream.addListener("audioStreamBuffer", (buffer) => {
        if (
          this.generation !== generation ||
          AppState.currentState !== "active"
        )
          return;
        // Expo timestamps each read before it queues the callback. Use the
        // shortest observed delivery delay to align the native and JS clocks.
        const now = performance.now();
        const originMs = now - buffer.timestamp * 1_000;
        streamOriginMs = Math.min(streamOriginMs, originMs);
        const lag = originMs - streamOriginMs;
        this.diagnostics?.capture(now, buffer.timestamp * 1_000, lag);
        if (lag > MAX_MIC_BACKLOG_MS) {
          if (this.diagnostics) this.diagnostics.stats.stale_drops++;
          return;
        }

        const pcm = normalizePcm16Mono(
          buffer.data,
          buffer.sampleRate,
          buffer.channels,
        );
        // Even the first callbacks can arrive together, before clock alignment.
        // Bound the burst without queuing audio for replay after a stall or mute.
        const throughMs =
          Math.max(now, sentThroughMs) + pcm.byteLength / INPUT_BYTES_PER_MS;
        if (!pcm.byteLength) return;
        if (throughMs - now > MAX_MIC_BACKLOG_MS) {
          if (this.diagnostics) this.diagnostics.stats.burst_drops++;
          return;
        }
        if (this.diagnostics)
          this.diagnostics.stats.offered_ms +=
            pcm.byteLength / INPUT_BYTES_PER_MS;
        sentThroughMs = throughMs;
        send(pcm);
      });
      if (usesLabSpeakerphone) {
        // prepare() configured the call route before any reply could play.
        this.routeStatus = stream.addListener("audioStreamStatus", (status) => {
          if (this.generation !== generation) return;
          const speaker =
            status.isStreaming &&
            "speakerActive" in status &&
            typeof status.speakerActive === "boolean"
              ? status.speakerActive
              : null;
          // Only a confirmed loudspeaker route should enable far-field filtering.
          this.speakerphone = speaker === true;
          this.diagnostics?.route(speaker, status);
          this.onSpeakerChange(speaker);
        });
      } else {
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          shouldPlayInBackground: false,
          shouldRouteThroughEarpiece: false,
        });
      }
      if (this.generation !== generation) return;
      await stream.start();
      if (this.generation !== generation) return;
      this.permissionTimer = setInterval(() => {
        void getRecordingPermissionsAsync().then(
          (p) => {
            if (this.generation === generation && !p.granted) revoke();
          },
          () => {
            if (this.generation === generation) revoke();
          },
        );
      }, 500);
    });
  }

  releaseCapture() {
    this.diagnostics?.micOff();
    this.generation++;
    clearInterval(this.permissionTimer);
    this.buffers?.remove();
    this.buffers = undefined;
    this.routeStatus?.remove();
    this.routeStatus = undefined;
    if (usesLabSpeakerphone) {
      this.speakerphone = false;
      this.onSpeakerChange(null);
    }
    const stream = this.recording;
    this.recording = undefined;
    if (!stream) return;
    void changeAudio(async () => {
      try {
        stream.stop();
      } finally {
        try {
          stream.release();
        } finally {
          // The native call player owns the duplex session until hang-up, including reattach.
          if (!usesLabSpeakerphone)
            await setAudioModeAsync({
              allowsRecording: false,
              playsInSilentMode: true,
              shouldUseVoiceCommunicationAndroid: false,
            });
        }
      }
    }).catch(() => {});
  }
  close() {
    this.resumePreparation?.();
    this.resumePreparation = undefined;
    this.diagnostics?.end();
    this.diagnostics = undefined;
    this.releaseCapture();
    const player = this.player;
    this.player = undefined;
    this.playback.set(false);
    if (player) {
      player.stop();
      void changeAudio(() => player.close()).catch(() => {});
    }
  }
}
