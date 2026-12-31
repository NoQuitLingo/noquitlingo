import { Buffer } from "buffer";
import { RealtimeCaptionTranscriptAccumulator } from "@noquitlingo/shared";

import {
  RealtimeCaptionClient,
  RealtimeCaptionClientError,
  type CaptionCompletedEvent,
  type RealtimeCaptionClientCallbacks,
  type RealtimeCaptionConnectionState,
} from "../../services/voice/RealtimeCaptionClient";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import type { MobileLiveCaptionStatus } from "./liveCaptions";

const TARGET_SAMPLE_RATE_HZ = 16_000;
const DEFAULT_SOURCE_SAMPLE_RATE_HZ = 44_100;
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
  MobileLiveCaptionAudioSample | MobileLiveCaptionPcm16Chunk;

export type MobileLiveCaptionSampleSubscription = {
  pause?: () => void;
  remove: () => void | Promise<void>;
  resume?: () => void;
  seek?: (seconds: number) => void;
  setCaptionLookaheadSeconds?: (seconds: number) => void;
  setPlaybackRate?: (rate: number) => void;
};

interface CaptionClient {
  readonly connectionState: RealtimeCaptionConnectionState;
  connect: (mode: "continuous", canOpen?: () => boolean) => Promise<unknown>;
  disconnect: () => void;
  finishInput: () => Promise<CaptionCompletedEvent>;
  sendAudio: (audio: ArrayBuffer) => void;
}

type CreateCaptionClient = (
  callbacks: RealtimeCaptionClientCallbacks,
) => CaptionClient;

type MobileLiveCaptionControllerOptions = {
  createCaptionClient?: CreateCaptionClient;
  defaultSourceSampleRate?: number;
  startAudioSampleStream: (
    listener: (sample: MobileLiveCaptionAudioInput) => void,
  ) =>
    | MobileLiveCaptionSampleSubscription
    | null
    | Promise<MobileLiveCaptionSampleSubscription | null>;
  canStartLiveCaptions?: () => boolean;
  /** A fresh socket needs an offer, even after pause or seek. */
  canOpen?: () => boolean;
  canUse?: () => boolean;
  isPlaybackActive?: () => boolean;
  unavailableMessage?: string;
  onStatus: (status: MobileLiveCaptionControllerStatus) => void;
  onPartial: (text: string) => void;
  onDone: (text?: string) => void;
  onError: (message: string, failure?: unknown) => void;
  onUnavailable: (message: string) => void;
  onClearPartial: () => void;
};

export function getMobileLiveCaptionAvailability({
  hasAudioSource,
  isAudioSamplingAvailable,
}: {
  hasAudioSource: boolean;
  isAudioSamplingAvailable: boolean;
}): {
  canStartLiveCaptions: boolean;
  unavailableReason?: "missing-source" | "unsupported-device";
} {
  if (!hasAudioSource) {
    return {
      canStartLiveCaptions: false,
      unavailableReason: "missing-source",
    };
  }
  if (!isAudioSamplingAvailable) {
    return {
      canStartLiveCaptions: false,
      unavailableReason: "unsupported-device",
    };
  }
  return { canStartLiveCaptions: true };
}

export class MobileLiveCaptionController {
  private readonly options: Required<
    Pick<
      MobileLiveCaptionControllerOptions,
      | "createCaptionClient"
      | "defaultSourceSampleRate"
      | "canStartLiveCaptions"
      | "unavailableMessage"
    >
  > &
    Omit<
      MobileLiveCaptionControllerOptions,
      | "createCaptionClient"
      | "defaultSourceSampleRate"
      | "canStartLiveCaptions"
      | "unavailableMessage"
    >;

  private captionClient: CaptionClient | null = null;
  private finishing: Promise<void> | null = null;
  private sampleSubscription: MobileLiveCaptionSampleSubscription | null = null;
  private sampleStartPromise: Promise<MobileLiveCaptionSampleSubscription | null> | null =
    null;
  private readonly transcript = new RealtimeCaptionTranscriptAccumulator();
  private disposed = false;
  private paused = false;
  private startPromise: Promise<void> | null = null;
  private captionGeneration = 0;
  private estimatedSourceSampleRate: number;
  private previousSampleTimestamp: number | null = null;

  constructor(options: MobileLiveCaptionControllerOptions) {
    this.options = {
      ...options,
      createCaptionClient:
        options.createCaptionClient ??
        ((callbacks) =>
          new RealtimeCaptionClient(callbacks, { canUse: options.canUse })),
      defaultSourceSampleRate:
        options.defaultSourceSampleRate ?? DEFAULT_SOURCE_SAMPLE_RATE_HZ,
      canStartLiveCaptions: options.canStartLiveCaptions ?? (() => true),
      unavailableMessage: options.unavailableMessage ?? "",
    };
    this.estimatedSourceSampleRate = this.options.defaultSourceSampleRate;
  }

  start(): Promise<void> {
    if (!this.startPromise) this.startPromise = this.startInternal();
    return this.startPromise;
  }

  pause(): void {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this.retireCaptionClient(true);
    this.sampleSubscription?.pause?.();
    this.options.onStatus("paused");
  }

  resume(): void {
    if (this.disposed || !this.paused || this.options.canUse?.() === false)
      return;
    this.paused = false;
    void this.restartCaptionSession(true);
  }

  setPlaybackRate(rate: number): void {
    this.sampleSubscription?.setPlaybackRate?.(rate);
  }

  setCaptionLookaheadSeconds(seconds: number): void {
    this.previousSampleTimestamp = null;
    this.transcript.reset();
    this.options.onClearPartial();
    this.sampleSubscription?.setCaptionLookaheadSeconds?.(seconds);
    void this.restartCaptionSession();
  }

  seek(seconds: number): void {
    this.previousSampleTimestamp = null;
    this.transcript.reset();
    this.options.onClearPartial();
    this.sampleSubscription?.seek?.(seconds);
    void this.restartCaptionSession();
  }

  async stop(): Promise<void> {
    // Retire pending credentials before native sample teardown can yield.
    if (this.captionClient?.connectionState !== "ready")
      this.retireCaptionClient();
    const subscription = this.sampleSubscription;
    this.sampleSubscription = null;
    await subscription?.remove();
    const client = this.captionClient;
    if (
      client?.connectionState === "ready" &&
      this.options.canUse?.() !== false
    ) {
      try {
        await client.finishInput();
      } catch {
        // Disposal below still closes a session that ended unexpectedly.
      }
    }
    await this.dispose();
    await this.finishing;
    this.options.onStatus("idle");
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.retireCaptionClient();
    const subscription = this.sampleSubscription;
    this.sampleSubscription = null;
    await subscription?.remove();
  }

  private retireCaptionClient(finish = false): void {
    // Fence old callbacks immediately, but let the server settle submitted PCM
    // before a replacement socket competes for the same allowance and slot.
    const client = this.captionClient;
    this.captionClient = null;
    this.captionGeneration += 1;
    if (
      finish &&
      client?.connectionState === "ready" &&
      this.options.canUse?.() !== false
    ) {
      this.finishing = this.finishRetiredClient(client).finally(() => {
        this.finishing = null;
      });
    } else {
      client?.disconnect();
    }
  }

  private async finishRetiredClient(client: CaptionClient): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.finishInput(),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 10_000);
        }),
      ]);
    } catch {
      // A failed finish is not evidence that the provider received nothing.
    } finally {
      clearTimeout(timeout);
      client.disconnect();
    }
  }

  private async startInternal(): Promise<void> {
    if (this.options.canUse?.() === false || this.options.canOpen?.() === false)
      return;
    this.paused = this.options.isPlaybackActive?.() === false;
    this.transcript.reset();
    if (!this.options.canStartLiveCaptions()) {
      this.options.onUnavailable(this.options.unavailableMessage);
      return;
    }
    if (this.paused) {
      this.options.onStatus("paused");
      return;
    }
    try {
      await this.activateCaptionSession();
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  private ensureSampleSubscription(): Promise<MobileLiveCaptionSampleSubscription | null> {
    if (this.sampleSubscription)
      return Promise.resolve(this.sampleSubscription);
    // A native sample subscription can finish starting after pause/resume.
    // Share that pending start so two generations cannot install competing taps.
    if (!this.sampleStartPromise) {
      this.sampleStartPromise = Promise.resolve()
        .then(() =>
          this.options.startAudioSampleStream((sample) =>
            this.handleAudioInput(sample),
          ),
        )
        .then(async (subscription) => {
          if (this.disposed || this.options.canUse?.() === false) {
            await subscription?.remove();
            return null;
          }
          this.sampleSubscription = subscription;
          if (this.paused) subscription?.pause?.();
          return subscription;
        })
        .finally(() => {
          this.sampleStartPromise = null;
        });
    }
    return this.sampleStartPromise;
  }

  private async activateCaptionSession(): Promise<void> {
    const generation = ++this.captionGeneration;
    const isActive = () =>
      !this.disposed &&
      !this.paused &&
      generation === this.captionGeneration &&
      this.options.canUse?.() !== false;
    this.options.onStatus("connecting");
    try {
      await this.connectCaptionSession(generation);
      if (!isActive()) return;
      const subscription = await this.ensureSampleSubscription();
      if (!isActive()) return;
      if (!subscription) {
        this.options.onUnavailable(this.options.unavailableMessage);
        await this.dispose();
        return;
      }
      this.options.onStatus("listening");
    } catch (error) {
      // Closing a pending connection on pause/seek must not fail its successor.
      if (!isActive()) return;
      if (
        error instanceof RealtimeCaptionClientError &&
        error.code === "cancelled"
      ) {
        this.options.onStatus("idle");
        await this.dispose();
        return;
      }
      throw error;
    }
  }

  private async connectCaptionSession(generation: number): Promise<void> {
    let client: CaptionClient;
    client = this.options.createCaptionClient({
      onCompleted: (event) => {
        if (!this.isCurrentClient(client, generation)) return;
        this.options.onDone(event.text || this.transcript.text);
        void this.dispose();
      },
      onDisconnect: () => {
        if (!this.isCurrentClient(client, generation)) return;
        reportMobileActionFailure(
          { code: "caption_connection_closed" },
          { operation: "podcast.live_captions.connection" },
        );
        this.options.onError("caption_connection_closed");
        void this.dispose();
      },
      onError: (event) => {
        if (!this.isCurrentClient(client, generation)) return;
        reportMobileActionFailure(
          { code: event.code },
          { operation: "podcast.live_captions.stream" },
        );
        this.options.onError(event.code || "caption_stream_error", event);
        void this.dispose();
      },
      onFinal: (event) => {
        if (!this.isCurrentClient(client, generation)) return;
        if (
          this.transcript.applyFinal({
            segmentId: event.segment_id,
            text: event.text,
          })
        ) {
          this.options.onPartial(this.transcript.text);
        }
      },
      onPartial: (event) => {
        if (!this.isCurrentClient(client, generation)) return;
        if (
          this.transcript.applyPartial({
            revision: event.revision,
            segmentId: event.segment_id,
            text: event.text,
          })
        ) {
          this.options.onPartial(this.transcript.text);
        }
      },
    });
    this.captionClient = client;
    await client.connect(
      "continuous",
      () =>
        this.isCurrentClient(client, generation) &&
        this.options.canOpen?.() !== false,
    );
  }

  private async restartCaptionSession(resuming = false): Promise<void> {
    if (this.disposed || this.paused || this.options.canUse?.() === false)
      return;
    if (this.options.canOpen?.() === false) {
      this.options.onStatus("idle");
      await this.dispose();
      return;
    }
    if (resuming) this.sampleSubscription?.resume?.();
    this.retireCaptionClient(true);
    this.transcript.reset();
    this.previousSampleTimestamp = null;
    if (this.finishing) {
      const generation = this.captionGeneration;
      await this.finishing;
      if (generation !== this.captionGeneration || this.disposed || this.paused)
        return;
      if (
        this.options.canUse?.() === false ||
        this.options.canOpen?.() === false
      ) {
        this.options.onStatus("idle");
        await this.dispose();
        return;
      }
    }
    try {
      await this.activateCaptionSession();
    } catch (error) {
      if (!this.disposed) {
        reportMobileActionFailure(error, {
          operation: "podcast.live_captions.restart",
        });
        this.options.onError("caption_restart_failed", error);
        await this.dispose();
      }
    }
  }

  private isCurrentClient(client: CaptionClient, generation: number): boolean {
    return (
      !this.disposed &&
      this.captionClient === client &&
      this.captionGeneration === generation
    );
  }

  private handleAudioInput(input: MobileLiveCaptionAudioInput): void {
    if (this.disposed || this.options.canUse?.() === false) return;
    if (isPcm16Chunk(input)) this.handlePcm16Chunk(input);
    else this.handleAudioSample(input);
  }

  private handlePcm16Chunk(chunk: MobileLiveCaptionPcm16Chunk): void {
    const client = this.captionClient;
    if (this.paused || client?.connectionState !== "ready") return;
    const bytes = Buffer.from(chunk.pcm16Base64, "base64");
    if (!bytes.byteLength || bytes.byteLength % 2) return;
    this.estimatedSourceSampleRate = TARGET_SAMPLE_RATE_HZ;
    if (
      typeof chunk.mediaEndTime === "number" &&
      Number.isFinite(chunk.mediaEndTime)
    ) {
      this.previousSampleTimestamp = chunk.mediaEndTime;
    }
    client.sendAudio(
      bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    );
  }

  private handleAudioSample(sample: MobileLiveCaptionAudioSample): void {
    const client = this.captionClient;
    if (this.paused || client?.connectionState !== "ready") return;
    const mono = mixAudioSampleToMono(sample);
    if (!mono.length) return;
    this.updateSampleRateEstimate(sample, mono.length);
    const pcm = floatTo16BitPcm(
      resampleLinear(
        mono,
        this.estimatedSourceSampleRate,
        TARGET_SAMPLE_RATE_HZ,
      ),
    );
    client.sendAudio(
      pcm.buffer.slice(
        pcm.byteOffset,
        pcm.byteOffset + pcm.byteLength,
      ) as ArrayBuffer,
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
      sample.sampleRate >= 8_000 &&
      sample.sampleRate <= 192_000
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
        estimatedRate >= 8_000 &&
        estimatedRate <= 192_000
      ) {
        this.estimatedSourceSampleRate = estimatedRate;
      }
    }
    this.previousSampleTimestamp = timestamp;
  }
}

function isPcm16Chunk(
  input: MobileLiveCaptionAudioInput,
): input is MobileLiveCaptionPcm16Chunk {
  return typeof (input as MobileLiveCaptionPcm16Chunk).pcm16Base64 === "string";
}

function mixAudioSampleToMono(
  sample: MobileLiveCaptionAudioSample,
): Float32Array {
  const channels = sample.channels.filter(
    (channel) => channel.frames.length > 0,
  );
  if (!channels.length) return new Float32Array();
  const frameCount = Math.max(
    ...channels.map((channel) => channel.frames.length),
  );
  const output = new Float32Array(frameCount);
  for (let index = 0; index < frameCount; index += 1) {
    let sum = 0;
    for (const channel of channels) sum += channel.frames[index] ?? 0;
    output[index] = sum / channels.length;
  }
  return output;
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
  for (let index = 0; index < outputLength; index += 1) {
    const sourceIndex = index * ratio;
    const leftIndex = Math.floor(sourceIndex);
    const rightIndex = Math.min(leftIndex + 1, input.length - 1);
    const fraction = sourceIndex - leftIndex;
    const left = input[leftIndex] ?? 0;
    const right = input[rightIndex] ?? left;
    output[index] = left + (right - left) * fraction;
  }
  return output;
}

function floatTo16BitPcm(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);
  for (let index = 0; index < input.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, input[index] ?? 0));
    output[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return output;
}
