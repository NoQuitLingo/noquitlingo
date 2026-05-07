import {
  createAppendAudioEvent,
  createCommitAudioEvent,
  floatTo16BitPcm,
  parseVoxtralRealtimeEvent,
  resampleLinear,
  VOXTRAL_DEFAULT_MODEL,
  VOXTRAL_DEFAULT_WS_URL,
  VOXTRAL_TARGET_SAMPLE_RATE,
  VOXTRAL_WEB_AUDIO_BUFFER_SIZE,
} from "../../utils/voxtralRealtime";
import type { LiveCaptionStatus } from "./realtimeCaptionState";

const WS_CONNECTING = 0;
const WS_OPEN = 1;

type AudioChunkHandler = (chunk: Float32Array, sampleRate: number) => void;

interface RealtimeAudioGraph {
  sampleRate: number;
  setAudioChunkHandler: (handler: AudioChunkHandler | null) => void;
  cleanup: () => void | Promise<void>;
}

interface PodcastRealtimeCaptionControllerOptions {
  audio: HTMLAudioElement;
  wsUrl?: string;
  model?: string;
  createWebSocket?: (url: string) => WebSocket;
  createAudioGraph?: (audio: HTMLAudioElement) => Promise<RealtimeAudioGraph>;
  onStatus: (status: LiveCaptionStatus) => void;
  onDelta: (delta: string) => void;
  onDone: (text?: string) => void;
  onError: (message: string) => void;
}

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

function captureMediaElementStream(audio: HTMLAudioElement): MediaStream | null {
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
    VOXTRAL_WEB_AUDIO_BUFFER_SIZE,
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
    const audioContext = new AudioCtx();
    const source = audioContext.createMediaElementSource(audio);
    const processor = audioContext.createScriptProcessor(
      VOXTRAL_WEB_AUDIO_BUFFER_SIZE,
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

    // A MediaElementAudioSourceNode permanently routes the element through Web
    // Audio, so keep the playback path connected for the element lifetime.
    source.connect(audioContext.destination);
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

function isSocketOpen(socket: WebSocket | null): socket is WebSocket {
  return socket?.readyState === WS_OPEN;
}

function canCloseSocket(socket: WebSocket | null): socket is WebSocket {
  return socket?.readyState === WS_CONNECTING || socket?.readyState === WS_OPEN;
}

export class PodcastRealtimeCaptionController {
  private readonly options: Required<
    Pick<
      PodcastRealtimeCaptionControllerOptions,
      "wsUrl" | "model" | "createWebSocket" | "createAudioGraph"
    >
  > &
    Omit<
      PodcastRealtimeCaptionControllerOptions,
      "wsUrl" | "model" | "createWebSocket" | "createAudioGraph"
    >;

  private socket: WebSocket | null = null;
  private audioGraph: RealtimeAudioGraph | null = null;
  private paused = false;
  private disposed = false;
  private startPromise: Promise<void> | null = null;

  constructor(options: PodcastRealtimeCaptionControllerOptions) {
    this.options = {
      ...options,
      wsUrl: options.wsUrl ?? VOXTRAL_DEFAULT_WS_URL,
      model: options.model ?? VOXTRAL_DEFAULT_MODEL,
      createWebSocket: options.createWebSocket ?? ((url) => new WebSocket(url)),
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
    if (!this.audioGraph) return;
    this.paused = false;
    this.options.onStatus("listening");
  }

  async stop(): Promise<void> {
    this.options.onStatus("stopping");
    if (isSocketOpen(this.socket)) {
      this.socket.send(JSON.stringify(createCommitAudioEvent(true)));
    }
    await this.dispose();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.audioGraph?.setAudioChunkHandler(null);

    const audioGraph = this.audioGraph;
    this.audioGraph = null;
    if (audioGraph) {
      await audioGraph.cleanup();
    }

    const socket = this.socket;
    this.socket = null;
    if (canCloseSocket(socket)) {
      socket.close(1000, "podcast realtime captions stopped");
    }
  }

  private async startInternal(): Promise<void> {
    this.disposed = false;
    this.paused = false;
    this.options.onStatus("connecting");

    const socket = this.options.createWebSocket(this.options.wsUrl);
    this.socket = socket;
    socket.onmessage = (event) => this.handleMessage(String(event.data));
    socket.onclose = () => {
      if (!this.disposed) {
        this.options.onStatus("idle");
      }
    };

    try {
      await this.waitForOpen(socket);
      if (this.disposed || this.socket !== socket) return;

      socket.onerror = () => {
        this.options.onError("Realtime caption server unavailable.");
      };
      socket.send(JSON.stringify({ type: "session.update", model: this.options.model }));
      socket.send(JSON.stringify(createCommitAudioEvent(false)));

      const audioGraph = await this.options.createAudioGraph(this.options.audio);
      if (this.disposed || this.socket !== socket) {
        await audioGraph.cleanup();
        return;
      }

      this.audioGraph = audioGraph;
      audioGraph.setAudioChunkHandler((chunk, sampleRate) => {
        this.handleAudioChunk(chunk, sampleRate);
      });
      this.options.onStatus("listening");
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  private waitForOpen(socket: WebSocket): Promise<void> {
    if (socket.readyState === WS_OPEN) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => {
        this.options.onError("Realtime caption server unavailable.");
        reject(new Error("Realtime caption server unavailable."));
      };
    });
  }

  private handleAudioChunk(chunk: Float32Array, sampleRate: number): void {
    if (this.paused || !isSocketOpen(this.socket)) {
      return;
    }

    const resampled = resampleLinear(
      chunk,
      sampleRate,
      VOXTRAL_TARGET_SAMPLE_RATE,
    );
    const pcm = floatTo16BitPcm(resampled);
    this.socket.send(JSON.stringify(createAppendAudioEvent(pcm)));
  }

  private handleMessage(raw: string): void {
    const event = parseVoxtralRealtimeEvent(raw);
    if (event.type === "transcription.delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      this.options.onDelta(delta);
      return;
    }
    if (event.type === "transcription.done") {
      const text = typeof event.text === "string" ? event.text : undefined;
      this.options.onDone(text);
      void this.dispose();
      return;
    }
    if (event.type === "error") {
      const message =
        typeof event.message === "string"
          ? event.message
          : "Realtime server error";
      this.options.onError(message);
    }
  }
}
