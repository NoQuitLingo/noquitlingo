import { getAccessToken } from "./auth";
import { Pcm16StreamPlayer } from "./interactive-tts-audio";
import { resolveAuthedWsUrl } from "../utils/backendEndpoint";

interface ConnectOptions {
  systemInstruction: string;
  profileId?: string;
}

interface ConversationErrorEvent {
  type: "error";
  code: string;
  message: string;
  retryable: boolean;
}

interface ConversationControlEvent {
  type?: string;
  turn_id?: string;
  response_id?: string;
  transcript_id?: string;
  role?: "user" | "assistant";
  text?: string;
  status?: "completed" | "cancelled" | "interrupted" | "failed";
  output_audio?: {
    encoding?: string;
    sample_rate_hz?: number;
    channels?: number;
  };
}

type AudioContextLike = AudioContext;

const getAudioContextCtor = (): typeof AudioContext => {
  const maybeWebkit = (
    window as Window & { webkitAudioContext?: typeof AudioContext }
  ).webkitAudioContext;
  return window.AudioContext || maybeWebkit || AudioContext;
};

export class RealtimeConversationClient {
  private socket: WebSocket | null = null;
  private captureContext: AudioContextLike | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private readonly output = new Pcm16StreamPlayer();
  private currentTurnId: string | null = null;
  private activeResponseId: string | null = null;
  private connectReject: ((error: Error) => void) | null = null;
  private disconnectNotified = false;

  isConnected = false;

  onDisconnect: () => void = () => {};
  onAudioLevel: (level: number) => void = () => {};
  onTranscript: (text: string, isUser: boolean) => void = () => {};
  onError: (error: unknown) => void = () => {};

  async connect({
    systemInstruction,
    profileId,
  }: ConnectOptions): Promise<void> {
    if (this.socket) throw new Error("Conversation is already connected.");
    this.disconnectNotified = false;

    try {
      await this.initAudio();
      await this.output.resume();
      const token = await getAccessToken();
      if (!token?.trim()) throw new Error("Authentication is required.");
      await this.connectWebSocket(
        resolveAuthedWsUrl("/api/voice/conversation/ws", token),
        systemInstruction,
        profileId,
      );
      await this.startStreaming();
      this.isConnected = true;
    } catch (error) {
      this.onError(error);
      this.disconnect();
      throw error;
    }
  }

  finishInput(): void {
    if (!this.currentTurnId) return;
    this.sendControl({ type: "input.end", turn_id: this.currentTurnId });
  }

  interrupt(playedOutputMs?: number): void {
    const responseId = this.activeResponseId;
    if (!responseId) return;
    this.output.stop();
    const message: Record<string, unknown> = {
      type: "response.interrupt",
      response_id: responseId,
    };
    if (playedOutputMs !== undefined) {
      message.played_output_ms = Math.max(0, Math.round(playedOutputMs));
    }
    this.sendControl(message);
  }

  disconnect(): void {
    this.finishDisconnect({ sendSessionClose: true });
  }

  private async initAudio(): Promise<void> {
    const AudioContextCtor = getAudioContextCtor();
    try {
      this.captureContext = new AudioContextCtor({ sampleRate: 16_000 });
    } catch {
      this.captureContext = new AudioContextCtor();
    }
    if (this.captureContext.state === "suspended") {
      await this.captureContext.resume();
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  }

  private connectWebSocket(
    url: string,
    systemInstruction: string,
    profileId?: string,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      this.socket = socket;
      this.connectReject = reject;
      const timeout = window.setTimeout(() => {
        reject(new Error("Conversation connection timed out."));
        this.disconnect();
      }, 10_000);

      socket.onopen = () => {
        const start: Record<string, unknown> = {
          type: "session.start",
          protocol_version: 1,
          system_instruction: systemInstruction,
        };
        if (profileId) start.profile_id = profileId;
        socket.send(JSON.stringify(start));
      };
      socket.onmessage = (event) => {
        void this.handleMessage(event.data).then((message) => {
          if (message?.type !== "session.ready") return;
          const output = message.output_audio;
          if (
            output?.encoding !== "pcm_s16le" ||
            output.sample_rate_hz !== 24_000 ||
            output.channels !== 1
          ) {
            reject(
              new Error("Conversation returned an unsupported audio format."),
            );
            this.disconnect();
            return;
          }
          window.clearTimeout(timeout);
          this.connectReject = null;
          resolve();
        });
      };
      socket.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("Conversation connection failed."));
      };
      socket.onclose = () => {
        window.clearTimeout(timeout);
        if (this.socket === socket) {
          this.finishDisconnect({ sendSessionClose: false });
        }
      };
    });
  }

  private async startStreaming(): Promise<void> {
    if (!this.captureContext || !this.stream) {
      throw new Error("Conversation audio is not initialized.");
    }
    this.source = this.captureContext.createMediaStreamSource(this.stream);
    if (!this.captureContext.audioWorklet) {
      throw new Error("AudioWorklet is required for realtime conversation.");
    }
    await this.captureContext.audioWorklet.addModule("/audio-worklet.js");
    this.workletNode = new AudioWorkletNode(
      this.captureContext,
      "audio-recorder-processor",
    );
    this.workletNode.port.onmessage = (event) => {
      this.processAudioData(event.data as Float32Array);
    };
    this.source.connect(this.workletNode);
  }

  private processAudioData(float32Data: Float32Array): void {
    const socket = this.socket;
    const context = this.captureContext;
    if (!socket || socket.readyState !== WebSocket.OPEN || !context) return;

    const samples =
      context.sampleRate === 16_000
        ? float32Data
        : this.resample(float32Data, context.sampleRate, 16_000);
    const pcm = new Int16Array(samples.length);
    for (let index = 0; index < samples.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, samples[index]));
      pcm[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    socket.send(pcm.buffer);

    let sum = 0;
    for (let index = 0; index < float32Data.length; index += 50) {
      sum += Math.abs(float32Data[index]);
    }
    this.onAudioLevel(sum / Math.max(1, float32Data.length / 50));
  }

  private async handleMessage(
    data: unknown,
  ): Promise<ConversationControlEvent | null> {
    if (data instanceof ArrayBuffer) {
      if (this.activeResponseId) this.output.enqueue(data);
      return null;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      const audio = await data.arrayBuffer();
      if (this.activeResponseId) this.output.enqueue(audio);
      return null;
    }
    if (typeof data !== "string") return null;

    let message: ConversationControlEvent;
    try {
      message = JSON.parse(data) as ConversationControlEvent;
    } catch {
      return null;
    }
    if (message.type === "input.ready") {
      this.currentTurnId = message.turn_id ?? null;
    } else if (message.type === "response.started") {
      this.activeResponseId = message.response_id ?? null;
    } else if (
      message.type === "transcript.delta" &&
      typeof message.text === "string"
    ) {
      this.onTranscript(message.text, message.role === "user");
    } else if (message.type === "response.done") {
      if (message.status !== "completed") this.output.stop();
      if (message.response_id === this.activeResponseId) {
        this.activeResponseId = null;
      }
    } else if (message.type === "error") {
      const error = message as ConversationErrorEvent;
      this.onError(
        Object.assign(new Error(error.message), { code: error.code }),
      );
    } else if (message.type === "session.closed") {
      this.finishDisconnect({ sendSessionClose: false });
    }
    return message;
  }

  private finishDisconnect({
    sendSessionClose,
  }: {
    sendSessionClose: boolean;
  }): void {
    const socket = this.socket;
    this.socket = null;
    this.isConnected = false;
    this.output.stop();
    if (sendSessionClose && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "session.close" }));
    }
    socket?.close();
    this.releaseCapture();
    void this.output.close();
    this.currentTurnId = null;
    this.activeResponseId = null;
    this.connectReject?.(
      new Error("Conversation disconnected before it was ready."),
    );
    this.connectReject = null;
    this.notifyDisconnected();
  }

  private sendControl(message: Record<string, unknown>): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(message));
  }

  private resample(
    data: Float32Array,
    fromRate: number,
    toRate: number,
  ): Float32Array {
    if (fromRate === toRate) return data;
    const ratio = fromRate / toRate;
    const result = new Float32Array(Math.round(data.length / ratio));
    for (let index = 0; index < result.length; index += 1) {
      const sourceIndex = index * ratio;
      const lower = Math.floor(sourceIndex);
      const fraction = sourceIndex - lower;
      result[index] =
        lower + 1 < data.length
          ? data[lower] * (1 - fraction) + data[lower + 1] * fraction
          : data[lower];
    }
    return result;
  }

  private releaseCapture(): void {
    this.workletNode?.disconnect();
    this.workletNode = null;
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.captureContext && this.captureContext.state !== "closed") {
      void this.captureContext.close();
    }
    this.captureContext = null;
  }

  private notifyDisconnected(): void {
    if (this.disconnectNotified) return;
    this.disconnectNotified = true;
    this.onDisconnect();
  }
}
