import { authFetch } from "../api/auth";
import { isDesktopRuntime, loadDesktopSettingsSnapshot } from "./desktopBridge";

export interface TtsPlaybackHandle {
  audio: HTMLAudioElement;
  objectUrl: string;
  release: () => void;
}

export function stopAndReleaseTts(handle: TtsPlaybackHandle | null): void {
  if (!handle) return;
  handle.audio.pause();
  handle.release();
}

async function shouldBlockRemoteTtsInDesktopLocalOnly(): Promise<boolean> {
  if (!isDesktopRuntime()) {
    return false;
  }

  try {
    const settings = await loadDesktopSettingsSnapshot();
    return settings?.desktopRuntimeMode === "local-only";
  } catch {
    return true;
  }
}

export async function playAuthenticatedTts(
  text: string,
  previousHandle: TtsPlaybackHandle | null = null,
  playbackRate?: number,
): Promise<TtsPlaybackHandle> {
  const trimmedText = text.trim();
  if (!trimmedText) {
    throw new Error("Text is required for TTS playback");
  }

  stopAndReleaseTts(previousHandle);

  if (await shouldBlockRemoteTtsInDesktopLocalOnly()) {
    throw new Error(
      "TTS playback in Local-Only mode needs a configured voice provider adapter before it can run.",
    );
  }

  const response = await authFetch(
    `/api/tts?text=${encodeURIComponent(trimmedText)}`,
  );
  if (!response.ok) {
    throw new Error(`TTS request failed (${response.status})`);
  }

  const audioBlob = await response.blob();
  const objectUrl = URL.createObjectURL(audioBlob);
  const audio = new Audio(objectUrl);
  if (typeof playbackRate === "number") {
    audio.playbackRate = playbackRate;
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    URL.revokeObjectURL(objectUrl);
  };

  audio.onended = release;
  audio.onerror = release;

  try {
    await audio.play();
    return { audio, objectUrl, release };
  } catch (error) {
    release();
    throw error;
  }
}
