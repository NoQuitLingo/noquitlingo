import {
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioRecorder,
  type AudioStatus,
} from "expo-audio";
import { getApiBaseUrl } from "../../lib/platform-init";
import { createBackendResolver } from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";
import {
  readAsStringAsync,
  writeAsStringAsync,
  deleteAsync,
  cacheDirectory,
  EncodingType,
} from "expo-file-system/legacy";
import { addWavHeaderToBase64, OUTPUT_SAMPLE_RATE } from "./audioUtils";
import { Platform } from "react-native";
import {
  createMobileAudioRecorder,
  MOBILE_VOICE_RECORDING_OPTIONS,
} from "../../utils/mobileAudio";

interface VoiceConfig {
  voiceName: string;
  systemInstruction: string;
}

type VoiceCallback = (event: VoiceEvent) => void;

interface VoiceEvent {
  type:
    | "transcript"
    | "audio_start"
    | "audio_end"
    | "interrupted"
    | "error"
    | "status";
  payload?: any;
}

export class MobileVoiceClient {
  private ws: WebSocket | null = null;
  private recording: AudioRecorder | null = null;
  private isConnected = false;
  private listeners: VoiceCallback[] = [];
  private audioQueue: string[] = []; // Paths to play
  private isPlaying = false;
  private currentSound: AudioPlayer | null = null;
  private currentSoundSubscription: { remove: () => void } | null = null;

  async connect(config: VoiceConfig) {
    if (this.ws) this.disconnect();

    try {
      await requestRecordingPermissionsAsync();
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        shouldPlayInBackground: true,
      });

      const apiBaseUrl = getApiBaseUrl() || "http://localhost:8000";
      const baseWsUrl =
        createBackendResolver(apiBaseUrl).resolveWsUrl("/ws/voice");
      const token = await authService.getAccessToken();
      const parsedWsUrl = new URL(baseWsUrl);
      if (token) {
        parsedWsUrl.searchParams.set("token", token);
      }
      const url = parsedWsUrl.toString();

      console.log(`Connecting to Voice Lab: ${url}`);
      this.ws = new WebSocket(url);

      this.ws.onopen = () => {
        console.log("Voice WS Connected");
        this.isConnected = true;
        this.emit("status", "connected");
        // Handshake
        this.ws?.send(JSON.stringify(config));
      };

      this.ws.onmessage = async (e) => {
        try {
          const msg = JSON.parse(e.data as string);
          this.handleMessage(msg);
        } catch (err) {
          console.error("WS Parse Error", err);
        }
      };

      this.ws.onerror = (e) => {
        console.error("WS Error", e);
        this.emit("error", "Connection error");
      };

      this.ws.onclose = () => {
        console.log("WS Closed");
        this.isConnected = false;
        this.emit("status", "disconnected");
      };
    } catch (e) {
      console.error("Connect Failed", e);
      this.emit("error", "Failed to connect");
    }
  }

  disconnect() {
    if (this.recording) {
      void this.recording.stop().catch(() => {
        // ignore cleanup failures during disconnect
      });
      this.recording = null;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
    this.stopPlayback();
  }

  async startRecording() {
    if (!this.isConnected) return;
    if (this.recording) return;

    try {
      // Stop playback if any (interrupt)
      this.stopPlayback();
      this.sendInterrupt(); // Tell backend to shut up

      const recording = createMobileAudioRecorder(
        MOBILE_VOICE_RECORDING_OPTIONS,
      );
      await recording.prepareToRecordAsync();
      recording.record();
      this.recording = recording;
      console.log("Recording started");
    } catch (e) {
      console.error("Start Recording Failed", e);
      this.emit("error", "Recording failed");
    }
  }

  async stopRecordingAndSend() {
    if (!this.recording) return;

    try {
      console.log("Stopping recording...");
      await this.recording.stop();
      const uri = this.recording.uri;

      if (uri) {
        // Read file
        const base64Data = await readAsStringAsync(uri, {
          encoding: EncodingType.Base64,
        });

        // Determine mime type
        const mimeType = Platform.OS === "ios" ? "audio/wav" : "audio/aac";

        // Send
        this.ws?.send(
          JSON.stringify({
            type: "audio",
            data: base64Data,
            mimeType: mimeType,
          }),
        );
        console.log(`Sent audio (${base64Data.length} chars)`);
      }

      this.recording = null;
    } catch (e) {
      console.error("Stop/Send Failed", e);
    }
  }

  private sendInterrupt() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "interrupted" }));
    }
    // The current backend might not handle client-side "interrupted" message explicitly in receive_loop,
    // but sending audio usually interrupts the model anyway.
  }

  private async handleMessage(msg: any) {
    switch (msg.type) {
      case "server_ready":
        this.emit("status", "ready");
        break;
      case "transcript":
        this.emit("transcript", msg);
        break;
      case "audio":
        await this.queueAudio(msg.data);
        break;
      case "turnComplete":
        // Maybe visual cue?
        break;
      case "interrupted":
        this.stopPlayback();
        this.audioQueue = [];
        break;
    }
  }

  private async queueAudio(pcmBase64: string) {
    try {
      // 1. Convert PCM -> WAV (Add Header)
      const wavBase64 = addWavHeaderToBase64(pcmBase64, OUTPUT_SAMPLE_RATE);

      // 2. Save to temp file
      const filename = `voice_chunk_${Date.now()}_${Math.random().toString(36).substring(7)}.wav`;
      const path = cacheDirectory + filename;
      await writeAsStringAsync(path, wavBase64, {
        encoding: EncodingType.Base64,
      });

      // 3. Queue
      this.audioQueue.push(path);

      // 4. Trigger Playback if idle
      if (!this.isPlaying) {
        this.playNext();
      }
    } catch (e) {
      console.error("Queue Audio Failed", e);
    }
  }

  private async playNext() {
    if (this.audioQueue.length === 0) {
      this.isPlaying = false;
      this.emit("audio_end", null);
      return;
    }

    this.isPlaying = true;
    const path = this.audioQueue.shift();
    if (!path) return;

    try {
      this.emit("audio_start", null);
      const sound = createAudioPlayer({ uri: path }, { updateInterval: 250 });
      this.currentSound = sound;

      const subscription = sound.addListener(
        "playbackStatusUpdate",
        async (status: AudioStatus) => {
          if (status.isLoaded && status.didJustFinish) {
            if (this.currentSound !== sound) {
              subscription.remove();
              return;
            }
            subscription.remove();
            this.currentSoundSubscription = null;
            sound.pause();
            sound.remove();
            if (this.currentSound === sound) {
              this.currentSound = null;
            }
            void deleteAsync(path, { idempotent: true });
            this.playNext();
          }
        },
      );
      this.currentSoundSubscription = subscription;
      sound.play();
    } catch (e) {
      console.error("Playback Failed", e);
      this.playNext(); // Skip error
    }
  }

  stopPlayback() {
    this.audioQueue = [];
    if (this.currentSound) {
      this.currentSoundSubscription?.remove();
      this.currentSoundSubscription = null;
      try {
        this.currentSound.pause();
        this.currentSound.remove();
      } catch {
        // ignore teardown race while tearing down playback
      }
      this.currentSound = null;
    }
    this.isPlaying = false;
  }

  // Event Emitter logic
  on(callback: VoiceCallback) {
    this.listeners.push(callback);
    return () => {
      this.listeners = this.listeners.filter((cb) => cb !== callback);
    };
  }

  private emit(type: VoiceEvent["type"], payload?: any) {
    this.listeners.forEach((cb) => cb({ type, payload }));
  }
}

export const mobileVoiceClient = new MobileVoiceClient();
