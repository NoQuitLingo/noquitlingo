import { isUsageErrorCode, safeUsageParams } from "@lumoralingo/api";
import {
  getSafeVoiceErrorCode,
  getSafeVoiceProtocolId,
} from "@lumoralingo/shared";

import {
  readVoiceBinaryMessage,
  resolveAuthenticatedVoiceWebSocketUrl,
} from "./voiceWebSocket";

export type RealtimeConversationConnectionState =
  "disconnected" | "connecting" | "ready" | "closing";
export type RealtimeConversationResponseStatus =
  "completed" | "cancelled" | "interrupted" | "failed";

export interface ConversationErrorEvent {
  type: "error";
  code: string;
  message: string;
  retryable: boolean;
  params?: Record<string, unknown>;
  turn_id?: string;
  response_id?: string;
}

export interface ConversationSessionReadyEvent {
  type: "session.ready";
  protocol_version: number;
  session_id: string;
  profile_id: string;
  input_audio: {
    encoding: string;
    sample_rate_hz: number;
    channels: number;
  };
  output_audio: {
    encoding: string;
    sample_rate_hz: number;
    channels: number;
  };
}

export interface ConversationTranscriptEvent {
  type: "transcript.delta" | "transcript.done";
  transcript_id: string;
  turn_id: string;
  response_id?: string;
  role: "user" | "assistant";
  text: string;
  status?: "final" | "discarded";
}

export interface ConversationResponseDoneEvent {
  type: "response.done";
  response_id: string;
  turn_id: string;
  status: RealtimeConversationResponseStatus;
}

export interface RealtimeConversationClientCallbacks {
  onAudioChunk?: (chunk: ArrayBuffer, responseId: string) => void;
  onError?: (error: ConversationErrorEvent) => void;
  onInputReady?: (turnId: string) => void;
  onPlaybackReset?: () => void;
  onResponseStarted?: (responseId: string, turnId: string) => void;
  onResponseDone?: (event: ConversationResponseDoneEvent) => void;
  onStateChange?: (state: RealtimeConversationConnectionState) => void;
  onTranscript?: (event: ConversationTranscriptEvent) => void;
  onDisconnect?: () => void;
}

type WebSocketFactory = (url: string) => WebSocket;

interface RealtimeConversationClientDependencies {
  resolveUrl?: (path: string) => Promise<string>;
  createWebSocket?: WebSocketFactory;
  connectTimeoutMs?: number;
}

const OPEN = 1;
const CONNECTING = 0;
const PROTOCOL_VERSION = 1;
const CONVERSATION_WS_PATH = "/api/voice/conversation/ws";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export class RealtimeConversationClientError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly params: Record<string, unknown> = {},
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = "RealtimeConversationClientError";
  }
}

export class RealtimeConversationClient {
  private socket: WebSocket | null = null;
  private state: RealtimeConversationConnectionState = "disconnected";
  private sessionId: string | null = null;
  private currentTurnId: string | null = null;
  private activeResponseId: string | null = null;
  private suppressActiveAudio = false;
  private connectionGeneration = 0;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveConnect:
    ((event: ConversationSessionReadyEvent) => void) | null = null;
  private rejectConnect: ((error: Error) => void) | null = null;
  private resolveClose: (() => void) | null = null;

  private readonly resolveUrl: (path: string) => Promise<string>;
  private readonly createWebSocket: WebSocketFactory;
  private readonly connectTimeoutMs: number;

  constructor(
    private readonly callbacks: RealtimeConversationClientCallbacks = {},
    dependencies: RealtimeConversationClientDependencies = {},
  ) {
    this.resolveUrl =
      dependencies.resolveUrl ?? resolveAuthenticatedVoiceWebSocketUrl;
    this.createWebSocket =
      dependencies.createWebSocket ?? ((url) => new WebSocket(url));
    this.connectTimeoutMs = dependencies.connectTimeoutMs ?? 10_000;
  }

  get connectionState(): RealtimeConversationConnectionState {
    return this.state;
  }

  get turnId(): string | null {
    return this.currentTurnId;
  }

  get responseId(): string | null {
    return this.activeResponseId;
  }

  async connect(options: {
    systemInstruction?: string | null;
    profileId?: string | null;
  }): Promise<ConversationSessionReadyEvent> {
    if (this.socket || this.state !== "disconnected") {
      throw new RealtimeConversationClientError(
        "Realtime conversation is already connected.",
        "invalid_state",
      );
    }

    const generation = this.connectionGeneration + 1;
    this.connectionGeneration = generation;
    this.setState("connecting");
    let url: string;
    try {
      url = await this.resolveUrl(CONVERSATION_WS_PATH);
    } catch (error) {
      if (this.connectionGeneration === generation) {
        this.setState("disconnected");
      }
      throw error;
    }
    if (this.connectionGeneration !== generation) {
      throw new RealtimeConversationClientError(
        "Realtime conversation connection was cancelled.",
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

    return new Promise<ConversationSessionReadyEvent>((resolve, reject) => {
      this.resolveConnect = resolve;
      this.rejectConnect = reject;
      this.connectTimer = setTimeout(() => {
        if (this.connectionGeneration !== generation) return;
        this.failConnection(
          new RealtimeConversationClientError(
            "Realtime conversation connection timed out.",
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
        if (options.systemInstruction?.trim()) {
          message.system_instruction = options.systemInstruction.trim();
        }
        if (options.profileId) message.profile_id = options.profileId;
        socket.send(JSON.stringify(message));
      };
      socket.onmessage = (event) => {
        if (this.connectionGeneration !== generation) return;
        void this.handleMessage(event.data, generation);
      };
      socket.onerror = () => {
        if (this.connectionGeneration !== generation) return;
        this.failConnection(
          new RealtimeConversationClientError(
            "Realtime conversation connection failed.",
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
            new RealtimeConversationClientError(
              "Realtime conversation closed before it was ready.",
              "provider_unavailable",
            ),
          );
        }
      };
    });
  }

  sendAudio(audio: ArrayBuffer): void {
    this.requireReady();
    if (!audio.byteLength || audio.byteLength % 2 !== 0) return;
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return;
    socket.send(audio);
  }

  finishInput(): void {
    this.requireReady();
    if (!this.currentTurnId) return;
    this.sendControl({ type: "input.end", turn_id: this.currentTurnId });
  }

  interrupt(playedOutputMs?: number): void {
    const responseId = this.activeResponseId;
    if (!responseId) return;
    this.suppressActiveAudio = true;
    this.callbacks.onPlaybackReset?.();
    const message: Record<string, unknown> = {
      type: "response.interrupt",
      response_id: responseId,
    };
    if (playedOutputMs !== undefined) {
      message.played_output_ms = Math.max(0, Math.round(playedOutputMs));
    }
    this.sendControl(message);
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
      new RealtimeConversationClientError(
        "Realtime conversation connection was cancelled.",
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
      if (
        this.connectionGeneration === generation &&
        this.activeResponseId &&
        !this.suppressActiveAudio &&
        binary.byteLength > 0 &&
        binary.byteLength % 2 === 0
      ) {
        this.callbacks.onAudioChunk?.(binary, this.activeResponseId);
      }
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
      const sessionId = getSafeVoiceProtocolId(message.session_id);
      const profileId = getSafeVoiceProtocolId(message.profile_id);
      const inputAudio = asRecord(message.input_audio);
      const outputAudio = asRecord(message.output_audio);
      const ready: ConversationSessionReadyEvent | null =
        sessionId && profileId
          ? {
              type: "session.ready",
              protocol_version: Number(message.protocol_version),
              session_id: sessionId,
              profile_id: profileId,
              input_audio: {
                encoding: String(inputAudio?.encoding ?? ""),
                sample_rate_hz: Number(inputAudio?.sample_rate_hz),
                channels: Number(inputAudio?.channels),
              },
              output_audio: {
                encoding: String(outputAudio?.encoding ?? ""),
                sample_rate_hz: Number(outputAudio?.sample_rate_hz),
                channels: Number(outputAudio?.channels),
              },
            }
          : null;
      if (!ready || !supportsCanonicalConversationAudio(ready)) {
        this.failConnection(
          new RealtimeConversationClientError(
            "The server returned unsupported conversation audio formats.",
            "provider_output_invalid",
          ),
        );
        return;
      }
      this.sessionId = sessionId;
      this.clearConnectTimer();
      this.setState("ready");
      this.resolveConnect?.(ready);
      this.resolveConnect = null;
      this.rejectConnect = null;
      return;
    }
    if (type === "input.ready") {
      const turnId = getSafeVoiceProtocolId(message.turn_id);
      if (!turnId) return;
      this.currentTurnId = turnId;
      this.callbacks.onInputReady?.(turnId);
      return;
    }
    if (type === "response.started") {
      const responseId = getSafeVoiceProtocolId(message.response_id);
      const turnId = getSafeVoiceProtocolId(message.turn_id);
      if (!responseId || !turnId) return;
      this.activeResponseId = responseId;
      this.suppressActiveAudio = false;
      this.callbacks.onResponseStarted?.(responseId, turnId);
      return;
    }
    if (type === "transcript.delta" || type === "transcript.done") {
      const transcriptId = getSafeVoiceProtocolId(message.transcript_id);
      const turnId = getSafeVoiceProtocolId(message.turn_id);
      const responseId = getSafeVoiceProtocolId(message.response_id);
      if (
        !transcriptId ||
        !turnId ||
        (message.role !== "user" && message.role !== "assistant") ||
        typeof message.text !== "string"
      ) {
        return;
      }
      const transcript: ConversationTranscriptEvent = {
        type,
        transcript_id: transcriptId,
        turn_id: turnId,
        role: message.role,
        text: message.text,
        ...(responseId ? { response_id: responseId } : {}),
        ...(message.status === "final" || message.status === "discarded"
          ? { status: message.status }
          : {}),
      };
      this.callbacks.onTranscript?.(transcript);
      return;
    }
    if (type === "response.done") {
      const responseId = getSafeVoiceProtocolId(message.response_id);
      const turnId = getSafeVoiceProtocolId(message.turn_id);
      if (!responseId || !turnId || responseId !== this.activeResponseId)
        return;
      const status: RealtimeConversationResponseStatus =
        message.status === "completed" ||
        message.status === "cancelled" ||
        message.status === "interrupted"
          ? message.status
          : "failed";
      const done: ConversationResponseDoneEvent = {
        type: "response.done",
        response_id: responseId,
        turn_id: turnId,
        status,
      };
      if (status !== "completed") this.callbacks.onPlaybackReset?.();
      this.activeResponseId = null;
      this.suppressActiveAudio = false;
      this.callbacks.onResponseDone?.(done);
      return;
    }
    if (type === "error") {
      const code = getSafeVoiceErrorCode(message.code);
      const turnId = getSafeVoiceProtocolId(message.turn_id);
      const responseId = getSafeVoiceProtocolId(message.response_id);
      const safeError: ConversationErrorEvent = {
        type: "error",
        code,
        message: "realtime_conversation_error",
        retryable: !isUsageErrorCode(code) && message.retryable === true,
        ...(isUsageErrorCode(code)
          ? { params: safeUsageParams(message.params) }
          : {}),
        ...(turnId ? { turn_id: turnId } : {}),
        ...(responseId ? { response_id: responseId } : {}),
      };
      this.callbacks.onError?.(safeError);
      if (this.state === "connecting") {
        this.failConnection(
          new RealtimeConversationClientError(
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

  private sendControl(message: Record<string, unknown>): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) {
      throw new RealtimeConversationClientError(
        "Realtime conversation is not connected.",
        "invalid_state",
      );
    }
    socket.send(JSON.stringify(message));
  }

  private requireReady(): void {
    if (this.state !== "ready" || !this.sessionId) {
      throw new RealtimeConversationClientError(
        "Realtime conversation is not ready.",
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
    this.currentTurnId = null;
    this.activeResponseId = null;
    this.suppressActiveAudio = false;
    const wasDisconnected = this.state === "disconnected";
    this.setState("disconnected");
    this.resolveClose?.();
    this.resolveClose = null;
    if (!wasDisconnected) this.callbacks.onDisconnect?.();
  }

  private setState(state: RealtimeConversationConnectionState): void {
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

function supportsCanonicalConversationAudio(
  event: ConversationSessionReadyEvent,
): boolean {
  return (
    event.protocol_version === PROTOCOL_VERSION &&
    event.input_audio?.encoding === "pcm_s16le" &&
    event.input_audio.sample_rate_hz === 16_000 &&
    event.input_audio.channels === 1 &&
    event.output_audio?.encoding === "pcm_s16le" &&
    event.output_audio.sample_rate_hz === 24_000 &&
    event.output_audio.channels === 1
  );
}
