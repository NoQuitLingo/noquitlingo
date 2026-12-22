import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import { File, FileMode, Paths, type FileHandle } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";
import {
  createPcmS16leWavHeader,
  resolveSpeechSynthesisPlaybackFormat,
  speechSynthesisApi,
  type FetchImplementation,
  type SpeechSynthesisPlaybackFormat,
  type SpeechSynthesisRequest,
} from "@noquitlingo/api";
import { refreshCapabilitiesOnRejection } from "@noquitlingo/shared/client-policy";

const MAX_TTS_AUDIO_BYTES = 32 * 1024 * 1024;
const mobileStreamingFetch = expoFetch as FetchImplementation;
const tempAudioByPlayer = new WeakMap<AudioPlayer, File>();

function deleteTempAudio(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Best-effort cache cleanup; playback resources are already released.
  }
}

function removeTempAudio(player: AudioPlayer): void {
  const file = tempAudioByPlayer.get(player);
  if (!file) return;
  tempAudioByPlayer.delete(player);
  deleteTempAudio(file);
}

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
  removeTempAudio(sound);
}

async function streamResponseToFile(
  response: Response,
  format: SpeechSynthesisPlaybackFormat,
  signal?: AbortSignal,
): Promise<File> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("TTS audio response is not streamable");
  }

  const advertisedLength = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(advertisedLength) &&
    advertisedLength > MAX_TTS_AUDIO_BYTES
  ) {
    await reader.cancel().catch(() => undefined);
    throw new Error("TTS audio response is too large");
  }

  const file = new File(
    Paths.cache,
    `tts_${Date.now()}_${Math.random().toString(36).slice(2)}.${format.extension}`,
  );
  let handle: FileHandle | null = null;
  let totalBytes = 0;
  try {
    try {
      file.create({ intermediates: true, overwrite: false });
      handle = file.open(FileMode.WriteOnly);
      if (format.pcmS16le) {
        handle.writeBytes(
          createPcmS16leWavHeader(
            0,
            format.pcmS16le.sampleRateHz,
            format.pcmS16le.channels,
          ),
        );
      }
      while (true) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        if (totalBytes + value.byteLength > MAX_TTS_AUDIO_BYTES) {
          throw new Error("TTS audio response is too large");
        }
        handle.writeBytes(value);
        totalBytes += value.byteLength;
      }
      if (totalBytes === 0) {
        throw new Error("TTS audio response is empty");
      }
      if (format.pcmS16le) {
        handle.offset = 0;
        handle.writeBytes(
          createPcmS16leWavHeader(
            totalBytes,
            format.pcmS16le.sampleRateHz,
            format.pcmS16le.channels,
          ),
        );
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      handle?.close();
    }
  } catch (error) {
    deleteTempAudio(file);
    throw error;
  }
  return file;
}

function createAbortError(): Error {
  const error = new Error("TTS playback was cancelled");
  error.name = "AbortError";
  return error;
}

export async function playAuthenticatedTts(
  text: string,
  previousSound: AudioPlayer | null,
  request: Omit<SpeechSynthesisRequest, "text"> = {},
  signal?: AbortSignal,
  onEnded?: () => void,
): Promise<AudioPlayer> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("TTS text is required");
  }

  await stopTtsPlayback(previousSound);

  const response = await refreshCapabilitiesOnRejection(
    speechSynthesisApi.synthesize(
      { ...request, text: trimmed },
      { fetchImplementation: mobileStreamingFetch, signal },
    ),
  );

  let format: SpeechSynthesisPlaybackFormat;
  try {
    format = resolveSpeechSynthesisPlaybackFormat(response.headers);
  } catch (error) {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  }
  const file = await streamResponseToFile(response, format, signal);
  if (signal?.aborted) {
    deleteTempAudio(file);
    throw createAbortError();
  }

  let sound: AudioPlayer;
  try {
    sound = createAudioPlayer({ uri: file.uri }, { updateInterval: 500 });
  } catch (error) {
    deleteTempAudio(file);
    throw error;
  }
  tempAudioByPlayer.set(sound, file);

  const subscription = sound.addListener(
    "playbackStatusUpdate",
    (status: AudioStatus) => {
      if (!status.isLoaded || !status.didJustFinish) return;
      subscription.remove();
      void stopTtsPlayback(sound).catch(() => {
        // ignore cleanup failures
      });
      onEnded?.();
    },
  );
  try {
    sound.play();
  } catch (error) {
    subscription.remove();
    await stopTtsPlayback(sound);
    throw error;
  }

  return sound;
}

/** Owns one mobile TTS slot, including its request, player, and temp file. */
export class TtsPlaybackSession {
  private generation = 0;
  private controller: AbortController | null = null;
  private sound: AudioPlayer | null = null;

  async play(
    text: string,
    request: Omit<SpeechSynthesisRequest, "text"> = {},
    onEnded?: () => void,
  ): Promise<AudioPlayer> {
    const generation = this.generation + 1;
    this.generation = generation;
    this.controller?.abort();
    const previousSound = this.sound;
    this.sound = null;
    const controller = new AbortController();
    this.controller = controller;

    try {
      await stopTtsPlayback(previousSound);
      if (this.generation !== generation || controller.signal.aborted) {
        throw createAbortError();
      }
      const sound = await playAuthenticatedTts(
        text,
        null,
        request,
        controller.signal,
        onEnded,
      );
      if (this.generation !== generation || controller.signal.aborted) {
        await stopTtsPlayback(sound);
        throw createAbortError();
      }
      this.sound = sound;
      return sound;
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  async stop(): Promise<void> {
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
    const sound = this.sound;
    this.sound = null;
    await stopTtsPlayback(sound);
  }
}
