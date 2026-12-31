import {
  RealtimeCaptionTranscriptAccumulator,
  retireRealtimeCaptionClient,
} from "@noquitlingo/shared";

import {
  copyInt16Buffer,
  floatTo16BitPcm,
  REALTIME_CAPTION_AUDIO_BUFFER_SIZE,
  REALTIME_CAPTION_SAMPLE_RATE_HZ,
  resampleLinear,
} from "../../api/realtime-caption-audio";
import {
  RealtimeCaptionClient,
  RealtimeCaptionClientError,
  type CaptionCompletedEvent,
  type RealtimeCaptionClientCallbacks,
  type RealtimeCaptionConnectionState,
} from "../../api/realtime-captions";
import type { LiveCaptionStatus } from "./realtimeCaptionState";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { getPodcastPlaybackAudioGraph } from "./podcastPlaybackAudioGraph";

type AudioChunkHandler = (chunk: Float32Array, sampleRate: number) => void;

interface RealtimeAudioGraph {
  sampleRate: number;
  setAudioChunkHandler: (handler: AudioChunkHandler | null) => void;
  cleanup: () => void | Promise<void>;
}

interface PodcastRealtimeCaptionControllerOptions {
  audio: HTMLAudioElement;
  canOpen?: () => boolean;
  canUse?: () => boolean;
  createCaptionClient?: CreateCaptionClient;
  createAudioGraph?: (audio: HTMLAudioElement) => Promise<RealtimeAudioGraph>;
  onStatus: (status: LiveCaptionStatus) => void;
  onPartial: (text: string) => void;
  onDone: (text?: string) => void;
  onError: (message: string, failure?: unknown) => void;
}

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

type AudioContextConstructor = new () => AudioContext;

type CapturableAudioElement = HTMLAudioElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

type PersistentMediaElementAudioGraph = {
  audioContext: AudioContext;
  source: MediaElementAudioSourceNode;
  processor: ScriptProcessorNode;
  silentGain: GainNode;
  handler: AudioChunkHandler | null;
  activeSession: symbol | null;
  captureConnected: boolean;
};

const mediaElementAudioGraphs = new WeakMap<
  HTMLAudioElement,
  PersistentMediaElementAudioGraph
>();

function getAudioContextConstructor(): AudioContextConstructor | null {
  return (
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: AudioContextConstructor })
      .webkitAudioContext ||
    null
  );
}

async function resumeAudioContext(audioContext: AudioContext): Promise<void> {
  if (audioContext.state === "suspended") {
    await audioContext.resume();
  }
}

function captureMediaElementStream(
  audio: HTMLAudioElement,
): MediaStream | null {
  const capturable = audio as CapturableAudioElement;
  const capture = capturable.captureStream || capturable.mozCaptureStream;
  if (!capture) return null;

  try {
    const stream = capture.call(capturable);
    return stream.getAudioTracks().length > 0 ? stream : null;
  } catch {
    return null;
  }
}

function createCapturedStreamAudioGraph(
  audioContext: AudioContext,
  mediaStream: MediaStream,
): RealtimeAudioGraph {
  const source = audioContext.createMediaStreamSource(mediaStream);
  const processor = audioContext.createScriptProcessor(
    REALTIME_CAPTION_AUDIO_BUFFER_SIZE,
    1,
    1,
  );
  const silentGain = audioContext.createGain();
  silentGain.gain.value = 0;

  let handler: AudioChunkHandler | null = null;
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    handler?.(input, audioContext.sampleRate);
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioContext.destination);

  return {
    sampleRate: audioContext.sampleRate,
    setAudioChunkHandler: (next) => {
      handler = next;
    },
    cleanup: async () => {
      handler = null;
      processor.disconnect();
      silentGain.disconnect();
      source.disconnect();
      if (audioContext.state !== "closed") {
        await audioContext.close();
      }
    },
  };
}

function connectPersistentCapture(
  graph: PersistentMediaElementAudioGraph,
): void {
  if (graph.captureConnected) return;
  graph.source.connect(graph.processor);
  graph.captureConnected = true;
}

function disconnectPersistentCapture(
  graph: PersistentMediaElementAudioGraph,
): void {
  if (!graph.captureConnected) return;
  graph.source.disconnect(graph.processor);
  graph.captureConnected = false;
}

async function createPersistentMediaElementAudioGraph(
  audio: HTMLAudioElement,
  AudioCtx: AudioContextConstructor,
): Promise<RealtimeAudioGraph> {
  let graph = mediaElementAudioGraphs.get(audio);

  if (!graph || graph.audioContext.state === "closed") {
    const { context: audioContext, source } = getPodcastPlaybackAudioGraph(
      audio,
      AudioCtx,
    );
    const processor = audioContext.createScriptProcessor(
      REALTIME_CAPTION_AUDIO_BUFFER_SIZE,
      1,
      1,
    );
    const silentGain = audioContext.createGain();
    silentGain.gain.value = 0;

    graph = {
      audioContext,
      source,
      processor,
      silentGain,
      handler: null,
      activeSession: null,
      captureConnected: false,
    };

    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      graph?.handler?.(input, audioContext.sampleRate);
    };

    processor.connect(silentGain);
    silentGain.connect(audioContext.destination);
    mediaElementAudioGraphs.set(audio, graph);
  }

  await resumeAudioContext(graph.audioContext);

  const sessionId = Symbol("podcast-realtime-caption-session");
  const release = () => {
    if (!graph || graph.activeSession !== sessionId) return;
    graph.handler = null;
    graph.activeSession = null;
    disconnectPersistentCapture(graph);
  };

  return {
    sampleRate: graph.audioContext.sampleRate,
    setAudioChunkHandler: (next) => {
      if (!next) {
        release();
        return;
      }
      graph.handler = next;
      graph.activeSession = sessionId;
      connectPersistentCapture(graph);
    },
    cleanup: release,
  };
}

async function createDefaultAudioGraph(
  audio: HTMLAudioElement,
): Promise<RealtimeAudioGraph> {
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) {
    throw new Error("Couldn't capture local playback audio.");
  }

  const capturedStream = captureMediaElementStream(audio);
  if (capturedStream) {
    const audioContext = new AudioCtx();
    await resumeAudioContext(audioContext);
    return createCapturedStreamAudioGraph(audioContext, capturedStream);
  }

  return createPersistentMediaElementAudioGraph(audio, AudioCtx);
}

export class PodcastRealtimeCaptionController {
  private readonly options: Required<
    Pick<
      PodcastRealtimeCaptionControllerOptions,
      "createCaptionClient" | "createAudioGraph"
    >
  > &
    Omit<
      PodcastRealtimeCaptionControllerOptions,
      "createCaptionClient" | "createAudioGraph"
    >;

  private captionClient: CaptionClient | null = null;
  private audioGraph: RealtimeAudioGraph | null = null;
  private readonly transcript = new RealtimeCaptionTranscriptAccumulator();
  private paused = false;
  private disposed = false;
  private startPromise: Promise<void> | null = null;

  constructor(options: PodcastRealtimeCaptionControllerOptions) {
    this.options = {
      ...options,
      createCaptionClient:
        options.createCaptionClient ??
        ((callbacks) =>
          new RealtimeCaptionClient(callbacks, { canUse: options.canUse })),
      createAudioGraph: options.createAudioGraph ?? createDefaultAudioGraph,
    };
  }

  start(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.startInternal();
    }
    return this.startPromise;
  }

  pause(): void {
    if (!this.audioGraph) return;
    this.paused = true;
    this.options.onStatus("paused");
  }

  resume(): void {
    if (!this.audioGraph || this.options.canUse?.() === false) return;
    this.paused = false;
    this.options.onStatus("listening");
  }

  async stop(): Promise<void> {
    this.options.onStatus("stopping");
    this.audioGraph?.setAudioChunkHandler(null);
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
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.audioGraph?.setAudioChunkHandler(null);

    const client = this.captionClient;
    this.captionClient = null;
    if (client) {
      if (this.options.canUse?.() === false) client.disconnect();
      else void retireRealtimeCaptionClient(client);
    }

    const audioGraph = this.audioGraph;
    this.audioGraph = null;
    await audioGraph?.cleanup();
  }

  private async startInternal(): Promise<void> {
    if (this.options.canUse?.() === false) return;
    this.disposed = false;
    this.paused = false;
    this.transcript.reset();
    this.options.onStatus("connecting");

    let client: CaptionClient;
    client = this.options.createCaptionClient({
      onCompleted: (event) => {
        if (this.disposed || this.captionClient !== client) return;
        this.options.onDone(event.text || this.transcript.text);
        void this.dispose();
      },
      onDisconnect: () => {
        if (this.disposed || this.captionClient !== client) return;
        this.options.onStatus("idle");
        void this.dispose();
      },
      onError: (event) => {
        if (this.disposed || this.captionClient !== client) return;
        reportWebActionFailure(
          { code: event.code },
          {
            operation: "podcast.live_captions.stream",
            severity: event.retryable ? "warning" : "error",
          },
        );
        this.options.onError(
          event.retryable
            ? "Live captions stopped. Try again."
            : "Live captions aren't available for this audio.",
          event,
        );
        void this.dispose();
      },
      onFinal: (event) => {
        if (this.disposed || this.captionClient !== client) return;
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
        if (this.disposed || this.captionClient !== client) return;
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

    try {
      await client.connect("continuous", this.options.canOpen);
      if (
        this.disposed ||
        this.captionClient !== client ||
        this.options.canUse?.() === false
      )
        return;

      const audioGraph = await this.options.createAudioGraph(
        this.options.audio,
      );
      if (
        this.disposed ||
        this.captionClient !== client ||
        this.options.canUse?.() === false
      ) {
        await audioGraph.cleanup();
        return;
      }

      this.audioGraph = audioGraph;
      audioGraph.setAudioChunkHandler((chunk, sampleRate) => {
        this.handleAudioChunk(chunk, sampleRate);
      });
      this.options.onStatus("listening");
    } catch (error) {
      if (
        error instanceof RealtimeCaptionClientError &&
        error.code === "cancelled"
      ) {
        if (!this.disposed && this.captionClient === client)
          this.options.onStatus("idle");
        await this.dispose();
        return;
      }
      await this.dispose();
      throw error;
    }
  }

  private handleAudioChunk(chunk: Float32Array, sampleRate: number): void {
    const client = this.captionClient;
    if (
      this.paused ||
      this.options.canUse?.() === false ||
      client?.connectionState !== "ready"
    ) {
      return;
    }

    const resampled = resampleLinear(
      chunk,
      sampleRate,
      REALTIME_CAPTION_SAMPLE_RATE_HZ,
    );
    const pcm = floatTo16BitPcm(resampled);
    client.sendAudio(copyInt16Buffer(pcm));
  }
}
