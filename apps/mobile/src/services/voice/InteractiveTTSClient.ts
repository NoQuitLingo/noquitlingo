import {
  apiGet,
  type components,
  isUsageErrorCode,
  safeUsageParams,
} from "@lumoralingo/api";
import {
  getSafeVoiceErrorCode,
  getSafeVoiceProtocolId,
} from "@lumoralingo/shared";
import * as Crypto from "expo-crypto";

import {
  readVoiceBinaryMessage,
  resolveAuthenticatedVoiceWebSocketUrl,
} from "./voiceWebSocket";

export type InteractiveTTSProfileCatalog =
  components["schemas"]["InteractiveTTSProfileCatalogSchema"];
export type InteractiveTTSProfile =
  components["schemas"]["InteractiveTTSProfileSchema"];

export type InteractiveTTSDoneStatus = "completed" | "interrupted" | "failed";
export type InteractiveTTSConnectionState =
  "disconnected" | "connecting" | "ready" | "closing";

export interface InteractiveTTSErrorEvent {
  type: "error";
  code: string;
  message: string;
  scope: "session" | "utterance";
  utterance_id?: string;
  retryable: boolean;
  params?: Record<string, unknown>;
}

export interface InteractiveTTSSessionReadyEvent {
  type: "session.ready";
  session_id: string;
  profile_id: string;
  audio: {
    encoding: string;
    sample_rate_hz: number;
    channels: number;
  };
}

export interface InteractiveTTSUtteranceDoneEvent {
  type: "utterance.done";
  utterance_id: string;
  status: InteractiveTTSDoneStatus;
}

export interface InteractiveTTSClientCallbacks {
  onAudioChunk?: (chunk: ArrayBuffer, utteranceId: string) => void;
  onError?: (error: InteractiveTTSErrorEvent) => void;
  onPlaybackReset?: () => void;
  onStateChange?: (state: InteractiveTTSConnectionState) => void;
  onUtteranceStarted?: (utteranceId: string) => void;
  onUtteranceDone?: (event: InteractiveTTSUtteranceDoneEvent) => void;
  onDisconnect?: () => void;
}

type WebSocketFactory = (url: string) => WebSocket;

interface InteractiveTTSClientDependencies {
  resolveUrl?: (path: string) => Promise<string>;
  createWebSocket?: WebSocketFactory;
  createUtteranceId?: () => string;
  connectTimeoutMs?: number;
}

const OPEN = 1;
const CONNECTING = 0;
const PROTOCOL_VERSION = 1;
const INTERACTIVE_TTS_WS_PATH = "/api/voice/synthesis/interactive/ws";
const INTERACTIVE_TTS_PROFILES_PATH =
  "/api/voice/synthesis/interactive/profiles";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export async function fetchInteractiveTTSProfiles(): Promise<InteractiveTTSProfileCatalog> {
  return apiGet(
    INTERACTIVE_TTS_PROFILES_PATH,
  ) as Promise<InteractiveTTSProfileCatalog>;
}

export class InteractiveTTSClientError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly params: Record<string, unknown> = {},
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "InteractiveTTSClientError";
  }
}

export class InteractiveTTSClient {
  private socket: WebSocket | null = null;
  private state: InteractiveTTSConnectionState = "disconnected";
  private sessionId: string | null = null;
  private activeUtteranceId: string | null = null;
  private inputEnded = false;
  private suppressActiveAudio = false;
  private connectionGeneration = 0;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveConnect:
    ((event: InteractiveTTSSessionReadyEvent) => void) | null = null;
  private rejectConnect: ((error: Error) => void) | null = null;
  private resolveClose: (() => void) | null = null;

  private readonly resolveUrl: (path: string) => Promise<string>;
  private readonly createWebSocket: WebSocketFactory;
  private readonly createUtteranceId: () => string;
  private readonly connectTimeoutMs: number;

  constructor(
    private readonly callbacks: InteractiveTTSClientCallbacks = {},
    dependencies: InteractiveTTSClientDependencies = {},
  ) {
    this.resolveUrl =
      dependencies.resolveUrl ?? resolveAuthenticatedVoiceWebSocketUrl;
    this.createWebSocket =
      dependencies.createWebSocket ?? ((url) => new WebSocket(url));
    this.createUtteranceId =
      dependencies.createUtteranceId ?? (() => Crypto.randomUUID());
    this.connectTimeoutMs = dependencies.connectTimeoutMs ?? 10_000;
  }

  get connectionState(): InteractiveTTSConnectionState {
    return this.state;
  }

  get currentUtteranceId(): string | null {
    return this.activeUtteranceId;
  }

  async connect(
    profileId?: string | null,
  ): Promise<InteractiveTTSSessionReadyEvent> {
    if (this.socket || this.state !== "disconnected") {
      throw new InteractiveTTSClientError(
        "Interactive speech synthesis is already connected.",
        "invalid_state",
      );
    }

    const generation = this.connectionGeneration + 1;
    this.connectionGeneration = generation;
    this.setState("connecting");
    let url: string;
    try {
      url = await this.resolveUrl(INTERACTIVE_TTS_WS_PATH);
    } catch (error) {
      if (this.connectionGeneration === generation) {
        this.setState("disconnected");
      }
      throw error;
    }
    if (this.connectionGeneration !== generation) {
      throw new InteractiveTTSClientError(
        "Interactive speech synthesis connection was cancelled.",
        "cancelled",
      );
    }

    let socket: WebSocket;
    try {
      socket = this.createWebSocket(url);
    } catch (error) {
      if (this.connectionGeneration === generation) {
        this.setState("disconnected");
      }
      throw error;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    return new Promise<InteractiveTTSSessionReadyEvent>((resolve, reject) => {
      this.resolveConnect = resolve;
      this.rejectConnect = reject;
      this.connectTimer = setTimeout(() => {
        if (this.connectionGeneration !== generation) return;
        this.failConnection(
          new InteractiveTTSClientError(
            "Interactive speech synthesis connection timed out.",
            "provider_timeout",
          ),
        );
      }, this.connectTimeoutMs);

      socket.onopen = () => {
        if (this.connectionGeneration !== generation) return;
        const message: Record<string, unknown> = {
          type: "session.start",
          protocol_version: PROTOCOL_VERSION,
        };
        if (profileId) message.profile_id = profileId;
        socket.send(JSON.stringify(message));
      };
      socket.onmessage = (event) => {
        if (this.connectionGeneration !== generation) return;
        void this.handleMessage(event.data, generation);
      };
      socket.onerror = () => {
        if (this.connectionGeneration !== generation) return;
        this.failConnection(
          new InteractiveTTSClientError(
            "Interactive speech synthesis connection failed.",
            "provider_unavailable",
          ),
        );
      };
      socket.onclose = () => {
        if (this.connectionGeneration !== generation) return;
        const wasConnecting = this.state === "connecting";
        this.finishDisconnect(socket);
        if (wasConnecting) {
          this.resolveConnect = null;
          this.rejectConnect = null;
          reject(
            new InteractiveTTSClientError(
              "Interactive speech synthesis closed before it was ready.",
              "provider_unavailable",
            ),
          );
        }
      };
    });
  }

  startUtterance(locale?: string | null): string {
    this.requireReady();
    if (this.activeUtteranceId) {
      throw new InteractiveTTSClientError(
        "Another utterance is already active.",
        "utterance_busy",
      );
    }
    const utteranceId = this.createUtteranceId();
    if (!utteranceId) {
      throw new InteractiveTTSClientError(
        "A secure utterance ID could not be created.",
        "internal_error",
      );
    }
    this.activeUtteranceId = utteranceId;
    this.inputEnded = false;
    this.suppressActiveAudio = false;
    const message: Record<string, unknown> = {
      type: "utterance.start",
      utterance_id: utteranceId,
    };
    if (locale) message.locale = locale;
    this.sendControl(message);
    return utteranceId;
  }

  appendText(utteranceId: string, text: string): void {
    this.requireActive(utteranceId);
    if (this.inputEnded || !text.trim()) {
      throw new InteractiveTTSClientError(
        "Text cannot be appended in the current state.",
        "invalid_state",
      );
    }
    this.sendControl({
      type: "text.append",
      utterance_id: utteranceId,
      text,
    });
  }

  endText(utteranceId: string): void {
    this.requireActive(utteranceId);
    if (this.inputEnded) return;
    this.inputEnded = true;
    this.sendControl({ type: "text.end", utterance_id: utteranceId });
  }

  interrupt(reason = "client_interrupt"): void {
    const utteranceId = this.activeUtteranceId;
    if (!utteranceId) return;
    this.suppressActiveAudio = true;
    this.callbacks.onPlaybackReset?.();
    this.sendControl({
      type: "utterance.interrupt",
      utterance_id: utteranceId,
      reason,
    });
  }

  async close(): Promise<void> {
    const socket = this.socket;
    if (!socket) {
      if (this.state !== "disconnected") this.disconnect();
      return;
    }
    this.callbacks.onPlaybackReset?.();
    if (socket.readyState !== OPEN) {
      this.disconnect();
      return;
    }

    this.setState("closing");
    socket.send(JSON.stringify({ type: "session.close" }));
    await new Promise<void>((resolve) => {
      this.resolveClose = resolve;
      this.closeTimer = setTimeout(() => {
        this.finishDisconnect(socket);
        resolve();
      }, 1_000);
    });
  }

  disconnect(): void {
    const socket = this.socket;
    const rejectConnect = this.rejectConnect;
    this.resolveConnect = null;
    this.rejectConnect = null;
    this.callbacks.onPlaybackReset?.();
    this.connectionGeneration += 1;
    this.finishDisconnect(socket);
    rejectConnect?.(
      new InteractiveTTSClientError(
        "Interactive speech synthesis connection was cancelled.",
        "cancelled",
      ),
    );
  }

  private async handleMessage(
    data: unknown,
    generation: number,
  ): Promise<void> {
    const binary = await readVoiceBinaryMessage(data);
    if (this.connectionGeneration !== generation) return;
    if (binary) {
      this.forwardAudio(binary, generation);
      return;
    }
    if (typeof data !== "string") return;

    let message: Record<string, unknown>;
    try {
      const parsed = JSON.parse(data);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return;
      message = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const type = message.type;
    if (type === "session.ready") {
      const audio = asRecord(message.audio);
      const sessionId = getSafeVoiceProtocolId(message.session_id);
      const profileId = getSafeVoiceProtocolId(message.profile_id);
      if (
        !sessionId ||
        !profileId ||
        audio?.encoding !== "pcm_s16le" ||
        audio.sample_rate_hz !== 24_000 ||
        audio.channels !== 1
      ) {
        this.failConnection(
          new InteractiveTTSClientError(
            "The server returned an unsupported audio format.",
            "provider_output_invalid",
          ),
        );
        return;
      }
      const ready: InteractiveTTSSessionReadyEvent = {
        type: "session.ready",
        session_id: sessionId,
        profile_id: profileId,
        audio: {
          encoding: "pcm_s16le",
          sample_rate_hz: 24_000,
          channels: 1,
        },
      };
      this.sessionId = sessionId;
      this.clearConnectTimer();
      this.setState("ready");
      this.resolveConnect?.(ready);
      this.resolveConnect = null;
      this.rejectConnect = null;
      return;
    }
    if (type === "utterance.started") {
      const utteranceId = String(message.utterance_id ?? "");
      if (utteranceId === this.activeUtteranceId) {
        this.callbacks.onUtteranceStarted?.(utteranceId);
      }
      return;
    }
    if (type === "utterance.done") {
      const utteranceId = getSafeVoiceProtocolId(message.utterance_id);
      if (!utteranceId || utteranceId !== this.activeUtteranceId) return;
      const status: InteractiveTTSDoneStatus =
        message.status === "completed" || message.status === "interrupted"
          ? message.status
          : "failed";
      const done: InteractiveTTSUtteranceDoneEvent = {
        type: "utterance.done",
        utterance_id: utteranceId,
        status,
      };
      if (status !== "completed") this.callbacks.onPlaybackReset?.();
      this.activeUtteranceId = null;
      this.inputEnded = false;
      this.suppressActiveAudio = false;
      this.callbacks.onUtteranceDone?.(done);
      return;
    }
    if (type === "error") {
      const code = getSafeVoiceErrorCode(message.code);
      const utteranceId = getSafeVoiceProtocolId(message.utterance_id);
      const safeError: InteractiveTTSErrorEvent = {
        type: "error",
        code,
        message: "voice_synthesis_error",
        scope: message.scope === "utterance" ? "utterance" : "session",
        retryable: !isUsageErrorCode(code) && message.retryable === true,
        ...(isUsageErrorCode(code)
          ? { params: safeUsageParams(message.params) }
          : {}),
        ...(utteranceId ? { utterance_id: utteranceId } : {}),
      };
      this.callbacks.onError?.(safeError);
      if (this.state === "connecting") {
        this.failConnection(
          new InteractiveTTSClientError(
            safeError.message,
            code,
            safeError.params,
            safeError.retryable,
          ),
        );
      }
      return;
    }
    if (type === "session.closed") {
      const socket = this.socket;
      this.finishDisconnect(socket);
      this.resolveClose?.();
      this.resolveClose = null;
    }
  }

  private forwardAudio(data: ArrayBuffer, generation: number): void {
    if (this.connectionGeneration !== generation) return;
    const utteranceId = this.activeUtteranceId;
    if (
      !utteranceId ||
      this.suppressActiveAudio ||
      data.byteLength === 0 ||
      data.byteLength % 2 !== 0
    ) {
      return;
    }
    this.callbacks.onAudioChunk?.(data, utteranceId);
  }

  private sendControl(message: Record<string, unknown>): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) {
      throw new InteractiveTTSClientError(
        "Interactive speech synthesis is not connected.",
        "invalid_state",
      );
    }
    socket.send(JSON.stringify(message));
  }

  private requireReady(): void {
    if (this.state !== "ready" || !this.sessionId) {
      throw new InteractiveTTSClientError(
        "Interactive speech synthesis is not ready.",
        "invalid_state",
      );
    }
  }

  private requireActive(utteranceId: string): void {
    this.requireReady();
    if (utteranceId !== this.activeUtteranceId) {
      throw new InteractiveTTSClientError(
        "The utterance is no longer active.",
        "invalid_state",
      );
    }
  }

  private failConnection(error: Error): void {
    this.rejectConnect?.(error);
    this.rejectConnect = null;
    this.resolveConnect = null;
    this.disconnect();
  }

  private finishDisconnect(socket: WebSocket | null): void {
    this.connectionGeneration += 1;
    this.clearConnectTimer();
    this.clearCloseTimer();
    if (
      socket &&
      (socket.readyState === OPEN || socket.readyState === CONNECTING)
    ) {
      socket.close();
    }
    if (this.socket === socket) this.socket = null;
    this.sessionId = null;
    this.activeUtteranceId = null;
    this.inputEnded = false;
    this.suppressActiveAudio = false;
    const wasDisconnected = this.state === "disconnected";
    this.setState("disconnected");
    this.resolveClose?.();
    this.resolveClose = null;
    if (!wasDisconnected) this.callbacks.onDisconnect?.();
  }

  private setState(state: InteractiveTTSConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.callbacks.onStateChange?.(state);
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private clearCloseTimer(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
  }
}
