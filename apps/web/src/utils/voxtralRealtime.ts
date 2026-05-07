export const VOXTRAL_DEFAULT_WS_URL = "ws://localhost:8001/v1/realtime";
export const VOXTRAL_DEFAULT_MODEL =
  "mistralai/Voxtral-Mini-4B-Realtime-2602";
export const VOXTRAL_TARGET_SAMPLE_RATE = 16000;
export const VOXTRAL_WEB_AUDIO_BUFFER_SIZE = 2048;
export const REALTIME_CAPTION_PROXY_WS_PATH = "/api/realtime-captions/ws";

export interface VoxtralAppendAudioEvent {
  type: "input_audio_buffer.append";
  audio: string;
}

export interface VoxtralCommitAudioEvent {
  type: "input_audio_buffer.commit";
  final: boolean;
}

export type VoxtralRealtimeEvent =
  | { type: "transcription.delta"; delta: string }
  | { type: "transcription.done"; text?: string }
  | { type: "error"; message: string; code?: string }
  | { type: string; [key: string]: unknown };

export function parseVoxtralRealtimeEvent(raw: string): VoxtralRealtimeEvent {
  try {
    const payload = JSON.parse(raw) as Record<string, unknown>;
    if (payload.type === "transcription.delta") {
      return {
        type: "transcription.delta",
        delta: typeof payload.delta === "string" ? payload.delta : "",
      };
    }
    if (payload.type === "transcription.done") {
      return {
        type: "transcription.done",
        text: typeof payload.text === "string" ? payload.text : undefined,
      };
    }
    if (payload.type === "error") {
      const error = payload.error as
        | { message?: string; code?: string }
        | undefined;
      return {
        type: "error",
        message:
          error?.message ||
          (typeof payload.message === "string"
            ? payload.message
            : "Realtime server error"),
        code: error?.code,
      };
    }
    return {
      type: typeof payload.type === "string" ? payload.type : "unknown",
      ...payload,
    };
  } catch {
    return { type: "error", message: "Received non-JSON realtime event" };
  }
}

export function appendRealtimeCaptionProxyUpstreamUrl(
  proxyWsUrl: string,
  upstreamUrl: string | null | undefined,
): string {
  const trimmed = upstreamUrl?.trim();
  if (!trimmed) {
    return proxyWsUrl;
  }

  try {
    const parsed = new URL(proxyWsUrl);
    parsed.searchParams.set("upstream_url", trimmed);
    return parsed.toString();
  } catch {
    return proxyWsUrl;
  }
}

export function appendRealtimeCaptionProvider(
  proxyWsUrl: string,
  provider: string | null | undefined,
): string {
  const trimmed = provider?.trim();
  if (!trimmed) {
    return proxyWsUrl;
  }

  try {
    const parsed = new URL(proxyWsUrl);
    parsed.searchParams.set("provider", trimmed);
    return parsed.toString();
  } catch {
    return proxyWsUrl;
  }
}

export function resampleLinear(
  input: Float32Array,
  sourceSampleRate: number,
  targetSampleRate: number,
): Float32Array {
  if (sourceSampleRate === targetSampleRate) {
    return input;
  }

  const outputLength = Math.max(
    1,
    Math.round((input.length * targetSampleRate) / sourceSampleRate),
  );
  const output = new Float32Array(outputLength);
  const ratio = sourceSampleRate / targetSampleRate;

  for (let i = 0; i < outputLength; i += 1) {
    const sourceIndex = i * ratio;
    const leftIndex = Math.floor(sourceIndex);
    const rightIndex = Math.min(leftIndex + 1, input.length - 1);
    const fraction = sourceIndex - leftIndex;
    const left = input[leftIndex] ?? 0;
    const right = input[rightIndex] ?? left;
    output[i] = left + (right - left) * fraction;
  }

  return output;
}

export function floatTo16BitPcm(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);

  for (let i = 0; i < input.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, input[i] ?? 0));
    output[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }

  return output;
}

export function int16ArrayToBase64(input: Int16Array): string {
  const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  let binary = "";
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  if (typeof btoa === "function") {
    return btoa(binary);
  }

  return Buffer.from(bytes).toString("base64");
}

export function createAppendAudioEvent(
  pcm: Int16Array,
): VoxtralAppendAudioEvent {
  return {
    type: "input_audio_buffer.append",
    audio: int16ArrayToBase64(pcm),
  };
}

export function createCommitAudioEvent(final: boolean): VoxtralCommitAudioEvent {
  return {
    type: "input_audio_buffer.commit",
    final,
  };
}
