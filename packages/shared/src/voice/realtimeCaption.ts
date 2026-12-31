import {
  authService,
  isUsageErrorCode,
  safeUsageParams,
  type ClientCapabilities,
} from "@noquitlingo/api";
import {
  getSafeVoiceErrorCode,
  getSafeVoiceProtocolId,
} from "../utils/voiceProtocolSafety";

export type RealtimeCaptionMode = "dictation" | "continuous";

export type RealtimeCaptionConnectionState =
  "disconnected" | "connecting" | "ready" | "finalizing" | "closing";

export function isRealtimeCaptionAvailable(
  feature: ClientCapabilities["features"]["captions"],
): boolean {
  return (
    feature?.state === "available" &&
    feature.mode === "streaming" &&
    Number.isFinite(feature.max_seconds) &&
    feature.max_seconds > 0
  );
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
  params?: Record<string, unknown>;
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
  canUse?: () => boolean;
  connectTimeoutMs?: number;
  createWebSocket: (url: string) => RealtimeCaptionSocket;
  resolveUrl: (path: string) => Promise<string>;
}

export const REALTIME_CAPTION_WS_PATH = "/api/voice/captions/ws";

const PROTOCOL_VERSION = 1;
const CONNECTING = 0;
const OPEN = 1;

export class RealtimeCaptionClientError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly params: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RealtimeCaptionClientError";
  }
}

const cancelled = () =>
  new RealtimeCaptionClientError(
    "Realtime caption connection was cancelled.",
    "cancelled",
  );

const permissionError = () =>
  new RealtimeCaptionClientError(
    "Turn on this feature in Settings → AI permissions to use it.",
    "ai.consent.required",
  );

// A player or composer can unmount and be replaced before the old socket
// acknowledges completion. Only wait for local teardown, never for live input.
const retiringCaptions = new Set<Promise<void>>();

export function retireRealtimeCaptionClient(
  client: Pick<
    ProviderNeutralRealtimeCaptionClient,
    "connectionState" | "finishInput" | "disconnect"
  > & { readonly awaitingSessionReady?: boolean },
): Promise<void> {
  if (
    client.connectionState !== "ready" &&
    client.connectionState !== "finalizing" &&
    !client.awaitingSessionReady
  ) {
    client.disconnect();
    return Promise.resolve();
  }
  const finish = async () => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.finishInput(),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 10_000);
        }),
      ]);
    } catch {
      // A retired owner cannot present results or errors. The backend still
      // requires a provider terminal; a local timeout proves nothing.
    } finally {
      clearTimeout(timeout);
      client.disconnect();
    }
  };
  const pending = finish();
  retiringCaptions.add(pending);
  return pending.finally(() => retiringCaptions.delete(pending));
}

export class ProviderNeutralRealtimeCaptionClient {
  private socket: RealtimeCaptionSocket | null = null;
  private state: RealtimeCaptionConnectionState = "disconnected";
  private sessionId: string | null = null;
  private startSent = false;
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
  private readonly canUse: () => boolean;

  constructor(
    private readonly callbacks: RealtimeCaptionClientCallbacks,
    dependencies: RealtimeCaptionClientDependencies,
  ) {
    this.resolveUrl = dependencies.resolveUrl;
    this.createWebSocket = dependencies.createWebSocket;
    this.connectTimeoutMs = dependencies.connectTimeoutMs ?? 10_000;
    this.canUse = dependencies.canUse ?? (() => true);
  }

  get connectionState(): RealtimeCaptionConnectionState {
    return this.state;
  }

  // Before dispatch, cancelled credentials/handshakes must not open a task.
  // After dispatch the server may already have reserved the voice slot.
  get awaitingSessionReady(): boolean {
    return this.state === "connecting" && this.startSent;
  }

  // A new offer is needed through dispatch of session.start, not for the
  // lifetime of a session. Consent (canUse) still applies to every frame.
  async connect(
    mode: RealtimeCaptionMode,
    canOpen?: () => boolean,
  ): Promise<CaptionSessionReadyEvent> {
    if (this.socket || this.state !== "disconnected") {
      throw new RealtimeCaptionClientError(
        "Realtime captions are already connected.",
        "invalid_state",
      );
    }
    if (!this.canUse()) throw permissionError();
    const generation = this.generation + 1;
    this.generation = generation;
    this.setState("connecting");

    let url: string;
    try {
      if (retiringCaptions.size) {
        const current = authService.captureRuntimeGuard();
        await Promise.all(retiringCaptions);
        if (
          this.generation !== generation ||
          !current() ||
          canOpen?.() === false
        )
          throw cancelled();
        if (!this.canUse()) throw permissionError();
      }
      url = await this.resolveUrl(REALTIME_CAPTION_WS_PATH);
      if (canOpen?.() === false) throw cancelled();
      if (!this.canUse()) throw permissionError();
    } catch (error) {
      if (this.generation === generation) this.setState("disconnected");
      throw error;
    }
    if (this.generation !== generation) throw cancelled();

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
        if (canOpen?.() === false) {
          this.failConnection(cancelled(), false);
          return;
        }
        if (!this.canUse()) {
          this.failConnection(permissionError(), false);
          return;
        }
        socket.send(
          JSON.stringify({
            type: "session.start",
            protocol_version: PROTOCOL_VERSION,
            mode,
            language: "auto",
          }),
        );
        this.startSent = true;
      };
      socket.onmessage = (event) => {
        if (this.generation !== generation || typeof event.data !== "string") {
          return;
        }
        const message = parseControlEvent(event.data);
        if (!message) return;
        if (message.type === "session.ready") {
          if (!this.canUse()) {
            this.failConnection(permissionError(), false);
            return;
          }
          const sessionId = getSafeVoiceProtocolId(message.session_id);
          const inputAudio = asRecord(message.input_audio);
          const limits = asRecord(message.limits);
          const ready: CaptionSessionReadyEvent | null =
            sessionId &&
            (message.mode === "continuous" || message.mode === "dictation")
              ? {
                  type: "session.ready",
                  protocol_version:
                    typeof message.protocol_version === "number"
                      ? message.protocol_version
                      : Number.NaN,
                  session_id: sessionId,
                  mode: message.mode,
                  input_audio: {
                    encoding:
                      typeof inputAudio?.encoding === "string"
                        ? inputAudio.encoding
                        : "",
                    sample_rate_hz:
                      typeof inputAudio?.sample_rate_hz === "number"
                        ? inputAudio.sample_rate_hz
                        : Number.NaN,
                    channels:
                      typeof inputAudio?.channels === "number"
                        ? inputAudio.channels
                        : Number.NaN,
                  },
                  limits: {
                    max_seconds:
                      typeof limits?.max_seconds === "number"
                        ? limits.max_seconds
                        : Number.NaN,
                  },
                }
              : null;
          if (!ready || !supportsCaptionInput(ready, mode)) {
            this.failConnection(
              new RealtimeCaptionClientError(
                "The server returned an unsupported caption audio format.",
                "audio_format_invalid",
              ),
            );
            return;
          }
          this.sessionId = sessionId;
          this.clearConnectTimer();
          this.connectReject = null;
          this.setState(this.completionPromise ? "finalizing" : "ready");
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
    if (!this.canUse()) {
      this.disconnect();
      return;
    }
    if (this.state !== "ready" || !this.sessionId) return;
    if (!audio.byteLength || audio.byteLength % 2) return;
    if (this.socket?.readyState === OPEN) this.socket.send(audio);
  }

  finishInput(): Promise<CaptionCompletedEvent> {
    if (!this.canUse()) {
      this.disconnect();
      return Promise.reject(permissionError());
    }
    if (this.completionPromise) return this.completionPromise;
    if (
      !this.awaitingSessionReady &&
      this.state !== "ready" &&
      this.state !== "finalizing"
    ) {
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
    if (this.state !== "finalizing") {
      // A retiring client can queue input.end behind session.start. Keep the
      // connect timeout and its rejection path until the server acknowledges.
      if (!this.awaitingSessionReady) this.setState("finalizing");
      this.socket?.send(JSON.stringify({ type: "input.end" }));
    }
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
        this.callbacks.onPartial?.({
          type: "transcript.partial",
          segment_id: Number(message.segment_id),
          revision: Number(message.revision),
          text: message.text,
        });
      }
      return;
    }
    if (message.type === "transcript.final") {
      if (
        Number.isInteger(message.segment_id) &&
        typeof message.text === "string"
      ) {
        this.callbacks.onFinal?.({
          type: "transcript.final",
          segment_id: Number(message.segment_id),
          text: message.text,
        });
      }
      return;
    }
    if (message.type === "input.ended") {
      // A server deadline or dictation endpoint can precede local Stop.
      if (this.state === "ready") this.setState("finalizing");
      this.callbacks.onInputEnded?.(getSafeCompletionReason(message.reason));
      return;
    }
    if (message.type === "session.completed") {
      if (typeof message.text !== "string") return;
      const completed: CaptionCompletedEvent = {
        type: "session.completed",
        text: message.text,
        reason: getSafeCompletionReason(message.reason),
      };
      // Owners may dispose synchronously in onCompleted. Do not let that
      // reject a successful finish or send input.end after a provider end.
      this.completionResolve?.(completed);
      this.clearCompletion();
      this.setState("closing");
      this.callbacks.onCompleted?.(completed);
      return;
    }
    if (message.type === "error") {
      const code = message.code;
      const consentRequired = code === "ai.consent.required";
      const event: CaptionErrorEvent = {
        type: "error",
        code: consentRequired ? code : getSafeVoiceErrorCode(code),
        message: "realtime_caption_error",
        retryable:
          !consentRequired &&
          !isUsageErrorCode(code) &&
          message.retryable === true,
        ...(isUsageErrorCode(code)
          ? { params: safeUsageParams(message.params) }
          : {}),
      };
      const error = new RealtimeCaptionClientError(
        event.message,
        event.code,
        event.params,
      );
      // This is already a specific failure. A generic onDisconnect first would
      // retire consumers before they can receive the real error code.
      if (this.state === "connecting") {
        this.failConnection(error, false);
      } else {
        this.completionReject?.(error);
        this.clearCompletion();
        this.finishDisconnect(this.socket, false);
      }
      this.callbacks.onError?.(event);
      return;
    }
    if (message.type === "session.closed") this.finishDisconnect(this.socket);
  }

  private failConnection(error: Error, notifyDisconnect = true): void {
    this.connectReject?.(error);
    this.connectReject = null;
    this.finishDisconnect(this.socket, notifyDisconnect);
  }

  private finishDisconnect(
    socket: RealtimeCaptionSocket | null,
    notifyDisconnect = true,
  ): void {
    this.generation += 1;
    this.clearConnectTimer();
    this.connectReject?.(
      new RealtimeCaptionClientError(
        "Realtime captions closed before they were ready.",
        "provider_unavailable",
      ),
    );
    this.connectReject = null;
    if (
      socket &&
      (socket.readyState === OPEN || socket.readyState === CONNECTING)
    ) {
      socket.close();
    }
    if (this.socket === socket) this.socket = null;
    this.sessionId = null;
    this.startSent = false;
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
    if (hadConnection && notifyDisconnect) this.callbacks.onDisconnect?.();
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseControlEvent(raw: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

function getSafeCompletionReason(
  value: unknown,
): CaptionCompletedEvent["reason"] {
  return value === "client_stop" ||
    value === "end_of_utterance" ||
    value === "max_duration"
    ? value
    : "provider_end";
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
