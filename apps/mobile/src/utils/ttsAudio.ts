import { Audio } from "expo-av";
import { authService } from "@lumoralingo/api";
import { getApiBaseUrl } from "../lib/platform-init";

export async function stopTtsPlayback(
  sound: Audio.Sound | null,
): Promise<void> {
  if (!sound) return;
  try {
    await sound.unloadAsync();
  } catch {
    // Ignore cleanup errors from already-unloaded sounds.
  }
}

export async function playAuthenticatedTts(
  text: string,
  previousSound: Audio.Sound | null,
): Promise<Audio.Sound> {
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

  const { sound } = await Audio.Sound.createAsync(source, {
    shouldPlay: true,
  });

  sound.setOnPlaybackStatusUpdate((status) => {
    if (!status.isLoaded || !status.didJustFinish) return;
    sound.setOnPlaybackStatusUpdate(null);
    void sound.unloadAsync().catch(() => {
      // ignore cleanup failures
    });
  });

  return sound;
}
