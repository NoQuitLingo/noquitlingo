import {
  createPcmS16leWavHeader,
  resolveSpeechSynthesisPlaybackFormat,
  speechSynthesisApi,
  type SpeechSynthesisPlaybackFormat,
  type SpeechSynthesisRequest,
} from "@lumoralingo/api";
import { refreshCapabilitiesOnRejection } from "@lumoralingo/shared/client-policy";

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

function createAbortError(): Error {
  const error = new Error("TTS playback was cancelled");
  error.name = "AbortError";
  return error;
}

export async function requestAuthenticatedTtsAudio(
  text: string,
  request: Omit<SpeechSynthesisRequest, "text"> = {},
  signal?: AbortSignal,
): Promise<Blob> {
  const trimmedText = text.trim();
  if (!trimmedText) {
    throw new Error("Text is required for TTS playback");
  }

  const response = await refreshCapabilitiesOnRejection(
    speechSynthesisApi.synthesize(
      {
        ...request,
        text: trimmedText,
      },
      { signal },
    ),
  );

  let format: SpeechSynthesisPlaybackFormat;
  try {
    format = resolveSpeechSynthesisPlaybackFormat(response.headers);
  } catch (error) {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  }
  const audio = await response.blob();
  if (!format.pcmS16le) return audio;

  return new Blob(
    [
      createPcmS16leWavHeader(
        audio.size,
        format.pcmS16le.sampleRateHz,
        format.pcmS16le.channels,
      ),
      audio,
    ],
    { type: "audio/wav" },
  );
}

export async function playAuthenticatedTts(
  text: string,
  previousHandle: TtsPlaybackHandle | null = null,
  playbackRate?: number,
  signal?: AbortSignal,
  request: Omit<SpeechSynthesisRequest, "text"> = {},
): Promise<TtsPlaybackHandle> {
  const trimmedText = text.trim();
  if (!trimmedText) {
    throw new Error("Text is required for TTS playback");
  }

  stopAndReleaseTts(previousHandle);

  const audioBlob = await requestAuthenticatedTtsAudio(
    trimmedText,
    request,
    signal,
  );
  if (signal?.aborted) throw createAbortError();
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
  const abortPlayback = () => {
    audio.pause();
    release();
  };
  signal?.addEventListener("abort", abortPlayback, { once: true });

  try {
    await audio.play();
    if (signal?.aborted) {
      audio.pause();
      release();
      throw createAbortError();
    }
    return { audio, objectUrl, release };
  } catch (error) {
    release();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortPlayback);
  }
}

/**
 * Owns one logical playback slot. Replaying or stopping aborts any in-flight
 * download as well as releasing an already-created audio element.
 */
export class TtsPlaybackSession {
  private generation = 0;
  private controller: AbortController | null = null;
  private handle: TtsPlaybackHandle | null = null;

  async play(
    text: string,
    playbackRate?: number,
    request: Omit<SpeechSynthesisRequest, "text"> = {},
  ): Promise<TtsPlaybackHandle> {
    this.stop();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;

    try {
      const handle = await playAuthenticatedTts(
        text,
        null,
        playbackRate,
        controller.signal,
        request,
      );
      if (this.generation !== generation || controller.signal.aborted) {
        stopAndReleaseTts(handle);
        throw createAbortError();
      }
      this.handle = handle;
      return handle;
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  stop(): void {
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
    stopAndReleaseTts(this.handle);
    this.handle = null;
  }
}
