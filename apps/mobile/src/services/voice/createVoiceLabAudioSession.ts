import { ExpoWavRealtimeVoiceAudioSession } from "./ExpoWavRealtimeVoiceAudioSession";
import {
  type RealtimeVoiceAudioCallbacks,
  type RealtimeVoiceAudioMode,
  type RealtimeVoiceAudioSession,
} from "./RealtimeVoiceAudioSession";
import { RnaaRealtimeVoiceAudioSession } from "./RnaaRealtimeVoiceAudioSession";

export type VoiceLabAudioEngine = "expo-wav" | "rnaa-pcm";

export const VOICE_LAB_AUDIO_ENGINES: ReadonlyArray<{
  id: VoiceLabAudioEngine;
  label: string;
  detail: string;
}> = [
  {
    id: "expo-wav",
    label: "Compatible playback",
    detail: "stable · uses temporary audio files",
  },
  {
    id: "rnaa-pcm",
    label: "Low-delay playback",
    detail: "experimental · plays audio directly",
  },
];

export function createVoiceLabAudioSession(
  engine: VoiceLabAudioEngine,
  callbacks: RealtimeVoiceAudioCallbacks,
  mode: RealtimeVoiceAudioMode = "output",
): RealtimeVoiceAudioSession {
  if (engine === "rnaa-pcm") {
    return new RnaaRealtimeVoiceAudioSession(callbacks, mode);
  }
  return new ExpoWavRealtimeVoiceAudioSession(callbacks, mode);
}
