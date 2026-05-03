import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import { authService } from "@lumoralingo/api";
import { getApiBaseUrl } from "../lib/platform-init";

export async function stopTtsPlayback(
  sound: AudioPlayer | null,
): Promise<void> {
  if (!sound) return;
  try {
    sound.pause();
    sound.remove();
  } catch {
    // Ignore cleanup errors from already-unloaded sounds.
  }
}

export async function playAuthenticatedTts(
  text: string,
  previousSound: AudioPlayer | null,
): Promise<AudioPlayer> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("TTS text is required");
  }

  await stopTtsPlayback(previousSound);

  let token = await authService.getAccessToken();
  if (token && (await authService.isTokenExpired())) {
    try {
      await authService.refreshAccessToken();
      token = await authService.getAccessToken();
    } catch {
      token = await authService.getAccessToken();
    }
  }

  const apiBase = getApiBaseUrl().replace(/\/$/, "");
  const url = `${apiBase}/api/tts?text=${encodeURIComponent(trimmed)}`;
  const source = token
    ? { uri: url, headers: { Authorization: `Bearer ${token}` } }
    : { uri: url };

  const sound = createAudioPlayer(source, { updateInterval: 500 });

  const subscription = sound.addListener(
    "playbackStatusUpdate",
    (status: AudioStatus) => {
      if (!status.isLoaded || !status.didJustFinish) return;
      subscription.remove();
      void stopTtsPlayback(sound).catch(() => {
        // ignore cleanup failures
      });
    },
  );
  sound.play();

  return sound;
}
