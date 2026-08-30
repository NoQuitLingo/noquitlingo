export type RealtimeCaptionMode = "dictation" | "continuous";

export type RealtimeCaptionConnectionState =
  "disconnected" | "connecting" | "ready" | "finalizing" | "closing";

export interface RealtimeCaptionCapability {
  enabled: boolean;
  mode: "streaming";
  max_seconds: number;
}

export interface CaptionSessionReadyEvent {
  type: "session.ready";
  protocol_version: number;
  session_id: string;
  mode: RealtimeCaptionMode;
  input_audio: {
    encoding: string;
    sample_rate_hz: number;
    channels: number;
  };
  limits: { max_seconds: number };
}

export interface CaptionPartialEvent {
  type: "transcript.partial";
  segment_id: number;
  revision: number;
  text: string;
}

export interface CaptionFinalEvent {
  type: "transcript.final";
  segment_id: number;
  text: string;
}

export interface CaptionCompletedEvent {
  type: "session.completed";
  text: string;
  reason: "client_stop" | "end_of_utterance" | "max_duration" | "provider_end";
}

export interface CaptionErrorEvent {
  type: "error";
  code: string;
  message: string;
  retryable: boolean;
}

export interface RealtimeCaptionClientCallbacks {
  onCompleted?: (event: CaptionCompletedEvent) => void;
  onDisconnect?: () => void;
  onError?: (event: CaptionErrorEvent) => void;
  onFinal?: (event: CaptionFinalEvent) => void;
  onInputEnded?: (reason: string) => void;
  onPartial?: (event: CaptionPartialEvent) => void;
  onStateChange?: (state: RealtimeCaptionConnectionState) => void;
}

export interface RealtimeCaptionSocket {
  readyState: number;
  onclose: ((event?: unknown) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onopen: ((event?: unknown) => void) | null;
  close: () => void;
  send: (data: string | ArrayBuffer) => void;
}

export interface RealtimeCaptionClientDependencies {
  connectTimeoutMs?: number;
  createWebSocket: (url: string) => RealtimeCaptionSocket;
  resolveUrl: (path: string) => Promise<string>;
}

export const REALTIME_CAPTION_WS_PATH = "/api/voice/captions/ws";
export const REALTIME_CAPTION_CAPABILITY_PATH =
  "/api/voice/captions/capability";

const PROTOCOL_VERSION = 1;
const CONNECTING = 0;
const OPEN = 1;

export class RealtimeCaptionClientError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "RealtimeCaptionClientError";
  }
}

export class ProviderNeutralRealtimeCaptionClient {
  private socket: RealtimeCaptionSocket | null = null;
  private state: RealtimeCaptionConnectionState = "disconnected";
  private sessionId: string | null = null;
  private generation = 0;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectReject: ((error: Error) => void) | null = null;
  private completionPromise: Promise<CaptionCompletedEvent> | null = null;
  private completionResolve: ((event: CaptionCompletedEvent) => void) | null =
    null;
  private completionReject: ((error: Error) => void) | null = null;
  private readonly resolveUrl: (path: string) => Promise<string>;
  private readonly createWebSocket: (url: string) => RealtimeCaptionSocket;
  private readonly connectTimeoutMs: number;

  constructor(
    private readonly callbacks: RealtimeCaptionClientCallbacks,
    dependencies: RealtimeCaptionClientDependencies,
  ) {
    this.resolveUrl = dependencies.resolveUrl;
    this.createWebSocket = dependencies.createWebSocket;
    this.connectTimeoutMs = dependencies.connectTimeoutMs ?? 10_000;
  }

  get connectionState(): RealtimeCaptionConnectionState {
    return this.state;
  }

  async connect(mode: RealtimeCaptionMode): Promise<CaptionSessionReadyEvent> {
    if (this.socket || this.state !== "disconnected") {
      throw new RealtimeCaptionClientError(
        "Realtime captions are already connected.",
        "invalid_state",
      );
    }
    const generation = this.generation + 1;
    this.generation = generation;
    this.setState("connecting");

    let url: string;
    try {
      url = await this.resolveUrl(REALTIME_CAPTION_WS_PATH);
    } catch (error) {
      if (this.generation === generation) this.setState("disconnected");
      throw error;
    }
    if (this.generation !== generation) {
      throw new RealtimeCaptionClientError(
        "Realtime caption connection was cancelled.",
        "cancelled",
      );
    }

    const socket = this.createWebSocket(url);
    this.socket = socket;
    return new Promise<CaptionSessionReadyEvent>((resolve, reject) => {
      this.connectReject = reject;
      this.connectTimer = setTimeout(() => {
        if (this.generation !== generation) return;
        this.failConnection(
          new RealtimeCaptionClientError(
            "Realtime caption connection timed out.",
            "provider_timeout",
          ),
        );
      }, this.connectTimeoutMs);

      socket.onopen = () => {
        if (this.generation !== generation) return;
        socket.send(
          JSON.stringify({
            type: "session.start",
            protocol_version: PROTOCOL_VERSION,
            mode,
            language: "auto",
          }),
        );
      };
      socket.onmessage = (event) => {
        if (this.generation !== generation || typeof event.data !== "string") {
          return;
        }
        const message = parseControlEvent(event.data);
        if (!message) return;
        if (message.type === "session.ready") {
          const ready = message as unknown as CaptionSessionReadyEvent;
          if (!supportsCaptionInput(ready, mode)) {
            this.failConnection(
              new RealtimeCaptionClientError(
                "The server returned an unsupported caption audio format.",
                "audio_format_invalid",
              ),
            );
            return;
          }
          this.sessionId = ready.session_id;
          this.clearConnectTimer();
          this.connectReject = null;
          this.setState("ready");
          resolve(ready);
          return;
        }
        this.handleControlEvent(message);
      };
      socket.onerror = () => {
        if (this.generation !== generation || this.state !== "connecting") {
          return;
        }
        this.failConnection(
          new RealtimeCaptionClientError(
            "Realtime caption connection failed.",
            "provider_unavailable",
          ),
        );
      };
      socket.onclose = () => {
        if (this.generation !== generation) return;
        const wasConnecting = this.state === "connecting";
        this.finishDisconnect(socket);
        if (wasConnecting) {
          reject(
            new RealtimeCaptionClientError(
              "Realtime captions closed before they were ready.",
              "provider_unavailable",
            ),
          );
        }
      };
    });
  }

  sendAudio(audio: ArrayBuffer): void {
    if (this.state !== "ready" || !this.sessionId) return;
    if (!audio.byteLength || audio.byteLength % 2) return;
    if (this.socket?.readyState === OPEN) this.socket.send(audio);
  }

  finishInput(): Promise<CaptionCompletedEvent> {
    if (this.completionPromise) return this.completionPromise;
    if (this.state !== "ready" || !this.sessionId) {
      return Promise.reject(
        new RealtimeCaptionClientError(
          "Realtime captions are not ready.",
          "invalid_state",
        ),
      );
    }
    this.completionPromise = new Promise<CaptionCompletedEvent>(
      (resolve, reject) => {
        this.completionResolve = resolve;
        this.completionReject = reject;
      },
    );
    this.setState("finalizing");
    this.socket?.send(JSON.stringify({ type: "input.end" }));
    return this.completionPromise;
  }

  close(): void {
    const socket = this.socket;
    if (socket?.readyState === OPEN) {
      socket.send(JSON.stringify({ type: "session.close" }));
    }
    this.setState("closing");
    this.finishDisconnect(socket);
  }

  disconnect(): void {
    this.finishDisconnect(this.socket);
  }

  private handleControlEvent(message: Record<string, unknown>): void {
    if (message.type === "transcript.partial") {
      if (
        Number.isInteger(message.segment_id) &&
        Number.isInteger(message.revision) &&
        typeof message.text === "string"
      ) {
        this.callbacks.onPartial?.(message as unknown as CaptionPartialEvent);
      }
      return;
    }
    if (message.type === "transcript.final") {
      if (
        Number.isInteger(message.segment_id) &&
        typeof message.text === "string"
      ) {
        this.callbacks.onFinal?.(message as unknown as CaptionFinalEvent);
      }
      return;
    }
    if (message.type === "input.ended") {
      this.callbacks.onInputEnded?.(String(message.reason ?? "provider_end"));
      return;
    }
    if (message.type === "session.completed") {
      if (
        typeof message.text !== "string" ||
        typeof message.reason !== "string"
      ) {
        return;
      }
      const completed = message as unknown as CaptionCompletedEvent;
      this.callbacks.onCompleted?.(completed);
      this.completionResolve?.(completed);
      this.clearCompletion();
      this.setState("closing");
      return;
    }
    if (message.type === "error") {
      const event = message as unknown as CaptionErrorEvent;
      const error = new RealtimeCaptionClientError(event.message, event.code);
      if (this.state === "connecting") {
        this.failConnection(error);
      } else {
        this.completionReject?.(error);
        this.clearCompletion();
        this.finishDisconnect(this.socket);
      }
      this.callbacks.onError?.(event);
      return;
    }
    if (message.type === "session.closed") this.finishDisconnect(this.socket);
  }

  private failConnection(error: Error): void {
    this.connectReject?.(error);
    this.connectReject = null;
    this.finishDisconnect(this.socket);
  }

  private finishDisconnect(socket: RealtimeCaptionSocket | null): void {
    this.generation += 1;
    this.clearConnectTimer();
    if (
      socket &&
      (socket.readyState === OPEN || socket.readyState === CONNECTING)
    ) {
      socket.close();
    }
    if (this.socket === socket) this.socket = null;
    this.sessionId = null;
    const hadConnection = this.state !== "disconnected";
    if (this.completionReject) {
      this.completionReject(
        new RealtimeCaptionClientError(
          "Realtime caption session disconnected.",
          "provider_unavailable",
        ),
      );
    }
    this.clearCompletion();
    this.setState("disconnected");
    if (hadConnection) this.callbacks.onDisconnect?.();
  }

  private clearCompletion(): void {
    this.completionPromise = null;
    this.completionResolve = null;
    this.completionReject = null;
  }

  private setState(state: RealtimeCaptionConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.callbacks.onStateChange?.(state);
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }
}

function parseControlEvent(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function supportsCaptionInput(
  event: CaptionSessionReadyEvent,
  mode: RealtimeCaptionMode,
): boolean {
  return (
    event.protocol_version === PROTOCOL_VERSION &&
    event.mode === mode &&
    Boolean(event.session_id) &&
    event.input_audio?.encoding === "pcm_s16le" &&
    event.input_audio.sample_rate_hz === 16_000 &&
    event.input_audio.channels === 1 &&
    Number.isInteger(event.limits?.max_seconds) &&
    event.limits.max_seconds > 0
  );
}
