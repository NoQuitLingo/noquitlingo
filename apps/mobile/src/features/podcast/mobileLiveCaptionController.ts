import { Buffer } from "buffer";
import { createBackendResolver } from "@lumoralingo/shared";

import type { MobileLiveCaptionStatus } from "./liveCaptions";

const WS_CONNECTING = 0;
const WS_OPEN = 1;
const VOXTRAL_DEFAULT_MODEL = "mistralai/Voxtral-Mini-4B-Realtime-2602";
const VOXTRAL_TARGET_SAMPLE_RATE = 16000;
const DEFAULT_SOURCE_SAMPLE_RATE = 44100;
const DEFAULT_UNAVAILABLE_MESSAGE = "Live CC requires a playable audio source.";

export const MOBILE_REALTIME_CAPTION_PROXY_WS_PATH =
  "/api/realtime-captions/ws";

export type MobileLiveCaptionControllerStatus = Extract<
  MobileLiveCaptionStatus,
  "idle" | "connecting" | "listening" | "paused"
>;

export type MobileLiveCaptionAudioSample = {
  channels: Array<{ frames: number[] }>;
  sampleRate?: number;
  timestamp: number;
};

export type MobileLiveCaptionPcm16Chunk = {
  channelCount: 1;
  mediaEndTime?: number;
  mediaStartTime?: number;
  pcm16Base64: string;
  sampleRate: 16000;
};

export type MobileLiveCaptionAudioInput =
  | MobileLiveCaptionAudioSample
  | MobileLiveCaptionPcm16Chunk;

export type MobileLiveCaptionSampleSubscription = {
  pause?: () => void;
  remove: () => void | Promise<void>;
  resume?: () => void;
  seek?: (seconds: number) => void;
  setCaptionLookaheadSeconds?: (seconds: number) => void;
  setPlaybackRate?: (rate: number) => void;
};

export type MobileLiveCaptionWebSocket = {
  readyState: number;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
};

type MobileLiveCaptionControllerOptions = {
  wsUrl: string;
  model?: string;
  defaultSourceSampleRate?: number;
  createWebSocket?: (url: string) => MobileLiveCaptionWebSocket;
  startAudioSampleStream: (
    listener: (sample: MobileLiveCaptionAudioInput) => void,
  ) =>
    | MobileLiveCaptionSampleSubscription
    | null
    | Promise<MobileLiveCaptionSampleSubscription | null>;
  canStartLiveCaptions?: () => boolean;
  unavailableMessage?: string;
  onStatus: (status: MobileLiveCaptionControllerStatus) => void;
  onDelta: (delta: string) => void;
  onDone: (text?: string) => void;
  onError: (message: string) => void;
  onUnavailable: (message: string) => void;
  onClearPartial: () => void;
};

type VoxtralRealtimeEvent =
  | { type: "transcription.delta"; delta: string }
  | { type: "transcription.done"; text?: string }
  | { type: "error"; message: string; code?: string }
  | { type: string; [key: string]: unknown };

export function appendMobileRealtimeCaptionUpstreamUrl(
  proxyWsUrl: string,
  upstreamUrl: string | null | undefined,
): string {
  const trimmed = upstreamUrl?.trim();
  if (!trimmed) return proxyWsUrl;

  try {
    const parsed = new URL(proxyWsUrl);
    parsed.searchParams.set("upstream_url", trimmed);
    return parsed.toString();
  } catch {
    return proxyWsUrl;
  }
}

export function appendMobileRealtimeCaptionProvider(
  proxyWsUrl: string,
  provider: string | null | undefined,
): string {
  const trimmed = provider?.trim();
  if (!trimmed) return proxyWsUrl;

  try {
    const parsed = new URL(proxyWsUrl);
    parsed.searchParams.set("provider", trimmed);
    return parsed.toString();
  } catch {
    return proxyWsUrl;
  }
}

export function resolveMobileRealtimeCaptionWsUrl({
  apiBaseUrl,
  provider,
  upstreamUrl,
}: {
  apiBaseUrl: string;
  provider?: string | null;
  upstreamUrl?: string | null;
}): string {
  const proxyWsUrl = createBackendResolver(apiBaseUrl).resolveWsUrl(
    MOBILE_REALTIME_CAPTION_PROXY_WS_PATH,
  );
  return appendMobileRealtimeCaptionUpstreamUrl(
    appendMobileRealtimeCaptionProvider(proxyWsUrl, provider),
    upstreamUrl,
  );
}

export function getMobileLiveCaptionAvailability({
  hasAudioSource,
  isAudioSamplingAvailable,
}: {
  hasAudioSource: boolean;
  isAudioSamplingAvailable: boolean;
}): {
  canStartLiveCaptions: boolean;
  unavailableMessage?: string;
} {
  if (!hasAudioSource) {
    return {
      canStartLiveCaptions: false,
      unavailableMessage: DEFAULT_UNAVAILABLE_MESSAGE,
    };
  }

  if (!isAudioSamplingAvailable) {
    return {
      canStartLiveCaptions: false,
      unavailableMessage: "Live captions are unavailable on this device.",
    };
  }

  return { canStartLiveCaptions: true };
}

function parseVoxtralRealtimeEvent(raw: string): VoxtralRealtimeEvent {
  try {
    const payload = JSON.parse(raw) as Record<string, unknown>;
    if (
      payload.type === "transcription.delta" ||
      payload.type === "response.audio_transcript.delta" ||
      payload.type === "conversation.item.input_audio_transcription.delta"
    ) {
      return {
        type: "transcription.delta",
        delta: typeof payload.delta === "string" ? payload.delta : "",
      };
    }
    if (
      payload.type === "transcription.done" ||
      payload.type === "response.audio_transcript.done" ||
      payload.type === "conversation.item.input_audio_transcription.completed"
    ) {
      return {
        type: "transcription.done",
        text:
          typeof payload.text === "string"
            ? payload.text
            : typeof payload.transcript === "string"
              ? payload.transcript
              : undefined,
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

function resampleLinear(
  input: Float32Array,
  sourceSampleRate: number,
  targetSampleRate: number,
): Float32Array {
  if (sourceSampleRate === targetSampleRate) return input;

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

function floatTo16BitPcm(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, input[i] ?? 0));
    output[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return output;
}

function int16ArrayToBase64(input: Int16Array): string {
  const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return Buffer.from(bytes).toString("base64");
}

function createAppendAudioEvent(pcm: Int16Array) {
  return createAppendAudioBase64Event(int16ArrayToBase64(pcm));
}

function createAppendAudioBase64Event(audio: string) {
  return {
    type: "input_audio_buffer.append",
    audio,
  };
}

function createCommitAudioEvent(final: boolean) {
  return {
    type: "input_audio_buffer.commit",
    final,
  };
}

function isSocketOpen(
  socket: MobileLiveCaptionWebSocket | null,
): socket is MobileLiveCaptionWebSocket {
  return socket?.readyState === WS_OPEN;
}

function canCloseSocket(
  socket: MobileLiveCaptionWebSocket | null,
): socket is MobileLiveCaptionWebSocket {
  return socket?.readyState === WS_CONNECTING || socket?.readyState === WS_OPEN;
}

function mixAudioSampleToMono(
  sample: MobileLiveCaptionAudioSample,
): Float32Array {
  const channels = sample.channels.filter((channel) => channel.frames.length > 0);
  if (!channels.length) return new Float32Array();

  const frameCount = Math.max(
    ...channels.map((channel) => channel.frames.length),
  );
  const output = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0;
    for (const channel of channels) {
      sum += channel.frames[i] ?? 0;
    }
    output[i] = sum / channels.length;
  }
  return output;
}

function isPcm16Chunk(
  input: MobileLiveCaptionAudioInput,
): input is MobileLiveCaptionPcm16Chunk {
  return typeof (input as MobileLiveCaptionPcm16Chunk).pcm16Base64 === "string";
}

function describeRealtimeClose(event?: { code?: number; reason?: string }) {
  const reason = event?.reason?.trim();
  if (reason) {
    return `Realtime caption connection closed: ${reason}`;
  }
  if (typeof event?.code === "number" && event.code !== 1000) {
    return `Realtime caption connection closed unexpectedly (code ${event.code}).`;
  }
  return "Realtime caption connection closed unexpectedly.";
}

export class MobileLiveCaptionController {
  private readonly options: Required<
    Pick<
      MobileLiveCaptionControllerOptions,
      | "model"
      | "defaultSourceSampleRate"
      | "createWebSocket"
      | "canStartLiveCaptions"
      | "unavailableMessage"
    >
  > &
    Omit<
      MobileLiveCaptionControllerOptions,
      | "model"
      | "defaultSourceSampleRate"
      | "createWebSocket"
      | "canStartLiveCaptions"
      | "unavailableMessage"
    >;

  private socket: MobileLiveCaptionWebSocket | null = null;
  private sampleSubscription: MobileLiveCaptionSampleSubscription | null = null;
  private disposed = false;
  private paused = false;
  private startPromise: Promise<void> | null = null;
  private estimatedSourceSampleRate: number;
  private previousSampleTimestamp: number | null = null;

  constructor(options: MobileLiveCaptionControllerOptions) {
    this.options = {
      ...options,
      model: options.model ?? VOXTRAL_DEFAULT_MODEL,
      defaultSourceSampleRate:
        options.defaultSourceSampleRate ?? DEFAULT_SOURCE_SAMPLE_RATE,
      createWebSocket:
        options.createWebSocket ??
        ((url) => new WebSocket(url) as unknown as MobileLiveCaptionWebSocket),
      canStartLiveCaptions: options.canStartLiveCaptions ?? (() => true),
      unavailableMessage:
        options.unavailableMessage ?? DEFAULT_UNAVAILABLE_MESSAGE,
    };
    this.estimatedSourceSampleRate = this.options.defaultSourceSampleRate;
  }

  start(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.startInternal();
    }
    return this.startPromise;
  }

  pause(): void {
    if (!this.socket) return;
    this.paused = true;
    this.sampleSubscription?.pause?.();
    this.options.onStatus("paused");
  }

  resume(): void {
    if (!this.socket) return;
    this.paused = false;
    this.sampleSubscription?.resume?.();
    this.options.onStatus("listening");
  }

  setPlaybackRate(rate: number): void {
    this.sampleSubscription?.setPlaybackRate?.(rate);
  }

  setCaptionLookaheadSeconds(seconds: number): void {
    this.previousSampleTimestamp = null;
    this.options.onClearPartial();
    this.sampleSubscription?.setCaptionLookaheadSeconds?.(seconds);
    if (isSocketOpen(this.socket)) {
      this.socket.send(JSON.stringify(createCommitAudioEvent(false)));
    }
  }

  seek(_seconds: number): void {
    this.previousSampleTimestamp = null;
    this.options.onClearPartial();
    this.sampleSubscription?.seek?.(_seconds);
    if (isSocketOpen(this.socket)) {
      this.socket.send(JSON.stringify(createCommitAudioEvent(false)));
    }
  }

  async stop(): Promise<void> {
    this.disposed = true;
    if (isSocketOpen(this.socket)) {
      this.socket.send(JSON.stringify(createCommitAudioEvent(true)));
    }
    await this.dispose();
    this.options.onStatus("idle");
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.sampleSubscription?.remove();
    this.sampleSubscription = null;

    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onmessage = null;
      socket.onerror = null;
      socket.onopen = null;
      socket.onclose = null;
    }
    if (canCloseSocket(socket)) {
      socket.close(1000, "mobile podcast live captions stopped");
    }
  }

  private async startInternal(): Promise<void> {
    this.disposed = false;
    this.paused = false;

    if (!this.options.canStartLiveCaptions()) {
      this.options.onUnavailable(this.options.unavailableMessage);
      return;
    }

    this.options.onStatus("connecting");
    const socket = this.options.createWebSocket(this.options.wsUrl);
    this.socket = socket;

    socket.onmessage = (event) => this.handleMessage(String(event.data));
    socket.onclose = (event) => {
      if (!this.disposed) {
        this.options.onError(describeRealtimeClose(event));
        void this.dispose();
      }
    };

    try {
      await this.waitForOpen(socket);
      if (this.disposed || this.socket !== socket) return;

      socket.onerror = () => {
        this.options.onError("Realtime caption server unavailable.");
      };
      socket.send(
        JSON.stringify({ type: "session.update", model: this.options.model }),
      );
      socket.send(JSON.stringify(createCommitAudioEvent(false)));

      const subscription = await this.options.startAudioSampleStream((sample) => {
        this.handleAudioInput(sample);
      });
      if (!subscription) {
        this.options.onUnavailable(this.options.unavailableMessage);
        await this.dispose();
        return;
      }

      this.sampleSubscription = subscription;
      this.options.onStatus("listening");
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  private waitForOpen(socket: MobileLiveCaptionWebSocket): Promise<void> {
    if (socket.readyState === WS_OPEN) return Promise.resolve();

    return new Promise((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => {
        this.options.onError("Realtime caption server unavailable.");
        reject(new Error("Realtime caption server unavailable."));
      };
    });
  }

  private handleAudioInput(input: MobileLiveCaptionAudioInput): void {
    if (this.disposed) return;

    if (isPcm16Chunk(input)) {
      this.handlePcm16Chunk(input);
      return;
    }

    this.handleAudioSample(input);
  }

  private handlePcm16Chunk(chunk: MobileLiveCaptionPcm16Chunk): void {
    if (this.paused || !isSocketOpen(this.socket)) return;
    if (!chunk.pcm16Base64) return;

    this.estimatedSourceSampleRate = VOXTRAL_TARGET_SAMPLE_RATE;
    if (typeof chunk.mediaEndTime === "number" && Number.isFinite(chunk.mediaEndTime)) {
      this.previousSampleTimestamp = chunk.mediaEndTime;
    }
    this.socket.send(JSON.stringify(createAppendAudioBase64Event(chunk.pcm16Base64)));
  }

  private handleAudioSample(sample: MobileLiveCaptionAudioSample): void {
    if (this.paused || !isSocketOpen(this.socket)) return;

    const mono = mixAudioSampleToMono(sample);
    if (!mono.length) return;

    this.updateSampleRateEstimate(sample, mono.length);
    const resampled = resampleLinear(
      mono,
      this.estimatedSourceSampleRate,
      VOXTRAL_TARGET_SAMPLE_RATE,
    );
    this.socket.send(
      JSON.stringify(createAppendAudioEvent(floatTo16BitPcm(resampled))),
    );
  }

  private updateSampleRateEstimate(
    sample: MobileLiveCaptionAudioSample,
    frameCount: number,
  ): void {
    const timestamp = sample.timestamp;
    if (!Number.isFinite(timestamp) || timestamp < 0) return;

    if (
      typeof sample.sampleRate === "number" &&
      Number.isFinite(sample.sampleRate) &&
      sample.sampleRate >= 8000 &&
      sample.sampleRate <= 192000
    ) {
      this.estimatedSourceSampleRate = sample.sampleRate;
      this.previousSampleTimestamp = timestamp;
      return;
    }

    if (this.previousSampleTimestamp !== null) {
      const elapsedSeconds = timestamp - this.previousSampleTimestamp;
      const estimatedRate = frameCount / elapsedSeconds;
      if (
        elapsedSeconds > 0 &&
        estimatedRate >= 8000 &&
        estimatedRate <= 192000
      ) {
        this.estimatedSourceSampleRate = estimatedRate;
      }
    }

    this.previousSampleTimestamp = timestamp;
  }

  private handleMessage(raw: string): void {
    if (this.disposed) return;

    const event = parseVoxtralRealtimeEvent(raw);
    if (event.type === "transcription.delta") {
      this.options.onDelta(
        typeof event.delta === "string" ? event.delta : "",
      );
      return;
    }
    if (event.type === "transcription.done") {
      this.options.onDone(
        typeof event.text === "string" ? event.text : undefined,
      );
      return;
    }
    if (event.type === "error") {
      this.options.onError(
        typeof event.message === "string" && event.message
          ? event.message
          : "Realtime server error",
      );
    }
  }
}
