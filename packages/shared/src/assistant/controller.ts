import {
  authService,
  type LiveAssistantModelId,
  type LiveAssistantProviderId,
} from "@noquitlingo/api";
import type { AssistantSurface } from "./useLiveAssistantModels";
import {
  isAssistantMessage,
  type components,
} from "@noquitlingo/api/src/assistant-v2";
import { newLocalEvidenceId } from "../localData/identity";
import {
  CameraAudioClock,
  CameraCapture,
  CameraSlot,
  type CameraDiagnostic,
  type CameraLimits,
} from "./camera";
import { UserSpeechActivity } from "./speechActivity";
import { ConversationHistory, type TimelineEntry } from "./history";
import {
  ClientExecutor,
  assistantName,
  allTools,
  clientTools,
  shareContext,
  type Call,
  type ClientPorts,
  type Frame,
  type Name,
  type Outcome,
} from "./domain";

export interface MediaPort {
  /** Optional packet-local IMA codec for continuous playback sessions. */
  readonly compactAudio?: {
    encode(data: ArrayBuffer, packQuiet?: boolean): ArrayBuffer;
    decode(data: ArrayBuffer): ArrayBuffer;
  };
  /** Optional Preview counters. No media, wire messages or session identifiers. */
  readonly diagnostics?: {
    ready(model: LiveAssistantModelId, resumed: boolean): void;
    sent(bytes: number, buffered?: number, wireBytes?: number): void;
    received(bytes: number): void;
    disconnected(code: number): void;
    camera?(phase: CameraDiagnostic): void;
  };
  /** If supplied, ask during the original Connect gesture, before opening the socket. */
  requestMicrophonePermission?(): Promise<boolean>;
  prepare(onOutputError?: () => void): Promise<void>;
  capture(
    send: (data: ArrayBuffer) => void,
    revoke: (reason?: "capture") => void,
    /** Request shorter native reads, not splitting audio after capture. */
    packetMs?: number,
  ): Promise<void>;
  releaseCapture(): void;
  /** Actual loudspeaker route during processed capture, when observable. */
  readonly speakerphone?: boolean;
  output(data: ArrayBuffer, continuous?: boolean): void;
  playing?(): boolean;
  /** Tracked playback requires a device clock and interruption feedback. */
  beginPlaybackItem?(
    id: string,
    onDrained: (id: string, playedMs: number) => void,
  ): void;
  interruptPlayback?(): { id: string; playedMs: number }[];
  flush(): void;
  silence(): void;
  close(): void;
}
export interface SessionPorts extends ClientPorts {
  platform: "web" | "desktop" | "mobile";
  followNavigation?: boolean;
  socket(
    startEventId: string,
    surface: AssistantSurface,
    canOpen: () => boolean,
  ): Promise<WebSocket | null>;
  media: MediaPort;
  cameraCapable?(): boolean;
  queryServer?(
    action: Call["action"],
    signal: AbortSignal,
    surface: AssistantSurface,
  ): Promise<Outcome>;
  onSessionEnd?(): void;
  notice(message: string): void;
  /** Floating clients can localize connection feedback without exposing Lab diagnostics. */
  connectionNotice?(
    reason:
      | "connectionFailed"
      | "callEnded"
      | "callRestored"
      | "anotherCall"
      | "callUnavailable"
      | "idleTimeout"
      | "signIn"
      | "rateLimited"
      | "audioUnsupported",
  ): string;
}
export type View = {
  state: "idle" | "connecting" | "ready" | "reconnecting" | "recovering";
  provider: LiveAssistantProviderId | null;
  profile: components["schemas"]["SessionProfile"] | null;
  outputMuted: boolean;
  canInterrupt: boolean;
  mic: boolean;
  micStarting: boolean;
  textPending: boolean;
  cameraLimits: CameraLimits | null;
  camera: CameraCapture | null;
  cameraSharing: boolean;
  actions: Name[];
  selected: Name[];
  timeline: TimelineEntry[];
};
type Payload<F = Frame> = F extends Frame
  ? Omit<F, "protocol_version" | "session_id" | "generation" | "event_id">
  : never;
const permissions: Record<
  LiveAssistantProviderId,
  components["schemas"]["Start"]["permission"]
> = {
  gemini: "allow_google_live_for_session",
  openai: "allow_openai_realtime_for_session",
  openai_live: "allow_openai_live_for_session",
};

const cameraPermissions: Record<
  LiveAssistantProviderId,
  components["schemas"]["CameraStart"]["permission"]
> = {
  gemini: "share_camera_with_google_for_session",
  openai: "share_camera_with_openai_realtime_for_session",
  openai_live: "share_camera_with_openai_live_for_session",
};

const idle = (): View => ({
  state: "idle",
  provider: null,
  profile: null,
  outputMuted: false,
  canInterrupt: false,
  mic: false,
  micStarting: false,
  textPending: false,
  cameraLimits: null,
  camera: null,
  cameraSharing: false,
  actions: [],
  selected: [],
  timeline: [],
});

function closeNotice(
  code: number,
  reason: string,
  wasConnecting: boolean,
  provider: string,
  notice?: SessionPorts["connectionNotice"],
): string {
  if (code === 4404)
    return (
      notice?.("callUnavailable") ??
      `${provider} is no longer available. Check the Assistant model in Settings.`
    );
  if (code === 4001 || code === 4401 || code === 4403)
    return (
      notice?.("signIn") ??
      "Access to this conversation ended. Sign in to the local lab again."
    );
  if (code === 4408 && reason === "idle_timeout")
    return (
      notice?.("idleTimeout") ??
      "The lab closed after 10 minutes without a conversation turn. Connect again to start a new conversation."
    );
  if (code === 4429)
    return (
      notice?.("anotherCall") ??
      "The lab is busy. End any other open lab conversation, then try again."
    );
  if (code === 1013 && reason === "provider_busy")
    return (
      notice?.("rateLimited") ??
      `${provider} is at capacity or its rate limit. Try connecting again later.`
    );
  if (notice) return notice(wasConnecting ? "connectionFailed" : "callEnded");
  if (code === 4409)
    return "The lab could not resume the previous conversation. Connect again to start a new one.";
  if (code === 1011 && reason === "provider_response")
    return `The lab could not read a response from ${provider}. Connect again to start a new conversation.`;
  if (code === 1011 && reason === "session_timeout")
    return "The lab timed out waiting for a session operation. Try connecting again.";
  if (code === 1011 && reason === "provider_ended")
    return wasConnecting
      ? `The lab could not reach ${provider}. Try connecting again.`
      : `The ${provider} connection ended. Connect again to start a new conversation.`;
  if (code === 1008 && reason === "input_rate")
    return "Input reached the lab too quickly. Connect again to start a new conversation.";
  if (code === 1008)
    return "The lab did not accept a session message. Try connecting again.";
  return wasConnecting
    ? "Could not connect to the local lab. Check the server and try again."
    : "The live connection ended. Connect again to start a new conversation.";
}
export function isLocalAssistantOrigin(origin: string) {
  try {
    const u = new URL(origin);
    if (u.username || u.password || !["http:", "https:"].includes(u.protocol))
      return false;
    if (u.hostname === "localhost" || u.hostname === "[::1]") return true;
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname)) return false;
    const ip = u.hostname.split(".").map(Number);
    return (
      ip.every((n) => n <= 255) &&
      (ip[0] === 127 ||
        ip[0] === 10 ||
        (ip[0] === 192 && ip[1] === 168) ||
        (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31))
    );
  } catch {
    return false;
  }
}
export class AssistantController {
  private view = idle();
  private listeners = new Set<() => void>();
  private ws: WebSocket | null = null;
  private generation = 0;
  private session = "";
  private guard = () => false;
  private off?: () => void;
  private executor: ClientExecutor | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private contextTimer?: ReturnType<typeof setTimeout>;
  private snapshotRevision = 0;
  private signature = "";
  private captureEpoch = 0;
  private micSent = false;
  private assistantResponding = false;
  private bargeObserved = false;
  private playback = new Set<string>();
  private interruptPending = false;
  private onUnavailable?: () => void;
  private unwatchOffer?: () => void;
  private captionTimer?: ReturnType<typeof setTimeout>;
  private history = new ConversationHistory((timeline, captionDelta) =>
    this.publish({ timeline }, captionDelta),
  );
  private speech?: UserSpeechActivity;
  private frameSlot = new CameraSlot();
  private cameraClock?: CameraAudioClock;
  private localCheck: AbortController | null = null;
  private selected = [...allTools];
  private sessionTools: Name[] = [];
  constructor(private ports: SessionPorts) {
    this.refreshScene();
  }
  setSelection(names: readonly Name[]) {
    if (this.view.state !== "idle") return;
    this.localCheck?.abort();
    this.selected = allTools.filter((n) => names.includes(n));
    this.publish({ selected: this.selected });
  }
  refreshScene = () => {
    if (this.view.state === "idle")
      this.publish({
        actions: this.ports.readContext().snapshot.actions,
        selected: this.selected,
      });
    else if (this.view.state === "ready" && !this.contextTimer) {
      this.contextTimer = setTimeout(() => {
        this.contextTimer = undefined;
        this.context();
      }, 350);
    }
  };
  private sceneContext() {
    return shareContext(this.ports.readContext(), this.sessionTools);
  }
  get = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(delta: Partial<View>, captionDelta = false) {
    const next = { ...this.view, ...delta };
    next.canInterrupt =
      next.state === "ready" &&
      next.profile?.playback_mode === "tracked_items" &&
      !this.interruptPending &&
      (this.assistantResponding || next.textPending || this.playback.size > 0);
    const batch =
      captionDelta &&
      this.ports.platform === "mobile" &&
      next.canInterrupt === this.view.canInterrupt;
    this.view = next;
    // Keep every delta, but don't make audio and input wait for a render per
    // token. New rows, controls and session changes flush immediately.
    if (batch) {
      this.captionTimer ??= setTimeout(() => this.notify(), 90);
    } else this.notify();
  }
  private notify() {
    clearTimeout(this.captionTimer);
    this.captionTimer = undefined;
    for (const f of this.listeners) f();
  }
  private live = (generation: number) =>
    generation === this.generation && this.guard();
  private compactAudio(ws: WebSocket) {
    return this.view.profile?.playback_mode === "continuous" &&
      ws.protocol?.endsWith(".ima")
      ? this.ports.media.compactAudio
      : undefined;
  }
  private send(payload: Payload, eventId = newLocalEvidenceId()) {
    if (!this.guard() || this.ws?.readyState !== 1) return false;
    const frame = {
      ...payload,
      protocol_version: 2,
      session_id: this.session,
      generation: this.generation,
      event_id: eventId,
    };
    if (!isAssistantMessage(frame)) throw Error("invalid_frame");
    this.ws.send(JSON.stringify(frame));
    return true;
  }
  /** Exercise exactly one selected action, without opening a socket or preparing media. */
  async runLocally(
    action: Call["action"],
    surface?: AssistantSurface,
  ): Promise<Outcome> {
    if (
      this.view.state !== "idle" ||
      this.localCheck ||
      !this.selected.includes(action.name) ||
      !this.ports.readContext().snapshot.actions.includes(action.name)
    )
      return { status: "denied", code: "not_admitted" };
    const call: Call = {
      type: "tool.call",
      protocol_version: 2,
      session_id: "local-check",
      generation: this.generation,
      event_id: newLocalEvidenceId(),
      turn_id: "local",
      call_id: newLocalEvidenceId(),
      tool_version: 1,
      deadline_ms:
        Date.now() + (action.name === "repeat_segment" ? 70000 : 12000),
      action,
    };
    if (!isAssistantMessage(call))
      return { status: "failed", code: "invalid_arguments" };
    const abort = new AbortController(),
      guard = authService.captureRuntimeGuard();
    this.localCheck = abort;
    try {
      let result: Outcome;
      if (action.name === "read_context") {
        result = {
          status: "succeeded",
          data: shareContext(this.ports.readContext(), this.selected),
        };
      } else if (clientTools.includes(action.name))
        result = await this.ports.executeTool(call, abort.signal);
      else if (surface && this.ports.queryServer)
        result = await this.ports.queryServer(action, abort.signal, surface);
      else return { status: "denied", code: "not_admitted" };
      if (abort.signal.aborted || !guard())
        return { status: "cancelled", code: "cancelled" };
      const reply = {
        type: "tool.result",
        protocol_version: 2,
        session_id: call.session_id,
        generation: call.generation,
        event_id: call.event_id,
        call_id: call.call_id,
        result,
      };
      if (!isAssistantMessage(reply))
        return { status: "outcome_unknown", code: "unconfirmed" };
      this.recordTool(call.call_id, action, result);
      return result;
    } catch {
      return { status: "outcome_unknown", code: "unconfirmed" };
    } finally {
      if (this.localCheck === abort) this.localCheck = null;
      this.refreshScene();
    }
  }
  async start({
    provider,
    modelId,
    surface,
    withMicrophone = false,
    onUnavailable,
    canStart,
    watchOffer,
  }: {
    provider: LiveAssistantProviderId;
    modelId: LiveAssistantModelId;
    surface: AssistantSurface;
    withMicrophone?: boolean;
    onUnavailable?(): void;
    canStart?(): boolean;
    watchOffer?(withdraw: () => void): () => void;
  }) {
    if (this.view.state !== "idle") return;
    if (this.localCheck) return;
    // Reject an unsupported Realtime device before permission prompts or a paid connection.
    if (
      provider === "openai" &&
      (!this.ports.media.beginPlaybackItem ||
        !this.ports.media.interruptPlayback)
    ) {
      this.ports.notice(
        this.ports.connectionNotice?.("audioUnsupported") ??
          `This audio device cannot report playback to ${assistantName(provider)}.`,
      );
      return;
    }
    const g = ++this.generation;
    this.session = newLocalEvidenceId();
    this.guard = authService.captureRuntimeGuard();
    this.sessionTools = this.ports.followNavigation
      ? [...this.selected]
      : this.ports
          .readContext()
          .snapshot.actions.filter((n) => this.selected.includes(n));
    this.executor = new ClientExecutor(
      {
        ...this.ports,
        executeTool: (call, signal) => {
          const context = this.sceneContext();
          if (!context.snapshot.actions.includes(call.action.name))
            return { status: "denied", code: "not_admitted" };
          if (call.action.name === "read_context")
            return { status: "succeeded", data: context };
          return this.ports.executeTool(call, signal);
        },
      },
      () => this.live(g),
    );
    this.snapshotRevision = 0;
    this.signature = "";
    this.onUnavailable = onUnavailable;
    this.history.start(provider);
    this.unwatchOffer = watchOffer?.(() => this.stop());
    this.off ??= authService.subscribeRuntimeRetirement(() => this.stop());
    const media = this.ports.media;
    this.publish({
      ...idle(),
      provider,
      actions: this.sceneContext().snapshot.actions,
      selected: this.selected,
      state: "connecting",
      micStarting: withMicrophone && !!media.requestMicrophonePermission,
    });
    if (withMicrophone && media.requestMicrophonePermission) {
      let granted: boolean;
      try {
        granted = await media.requestMicrophonePermission();
      } catch {
        if (this.live(g))
          this.fail("Could not check microphone access. Try connecting again.");
        return;
      }
      if (!this.live(g)) return;
      if (!granted) {
        this.fail(
          "Microphone access is needed for this call. Allow it in Settings, then connect again.",
        );
        return;
      }
      this.publish({ micStarting: false });
    }
    try {
      await media.prepare(() => {
        if (this.live(g))
          this.fail(
            "Audio playback failed. Check your audio device and connect again.",
          );
      });
    } catch {
      if (this.live(g))
        this.fail(
          "Could not prepare audio. Check your audio device and try connecting again.",
        );
      return;
    }
    if (!this.live(g)) return;
    try {
      await this.connect(g, withMicrophone ? "start-with-mic" : "start", {
        surface,
        modelId,
        canStart,
      });
    } catch {
      if (this.live(g))
        this.fail(
          this.ports.connectionNotice?.("connectionFailed") ??
            "Could not connect to the local lab. Check your sign-in and server, then try again.",
        );
    }
  }
  private async connect(
    g: number,
    mode: "start" | "start-with-mic" | "resume",
    target: {
      surface: AssistantSurface;
      modelId: LiveAssistantModelId;
      canStart?(): boolean;
    },
    waitedForGrace = false,
  ) {
    // Reattachment keeps the journal identity, but gets a new transport ID.
    const startEventId = newLocalEvidenceId();
    // A resume reattaches the already authorized session, still fenced by
    // the exact-offer watcher. An initial handshake needs a live choice.
    const canOpen = () =>
      this.live(g) && (mode === "resume" || target.canStart?.() !== false);
    const ws = await this.ports.socket(startEventId, target.surface, canOpen);
    if (!ws) {
      if (this.live(g)) this.stop();
      return;
    }
    if (!this.live(g)) {
      ws.close();
      return;
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    const provider = this.view.provider;
    if (!provider) throw Error("provider_required");
    const valid = () => this.live(g) && ws === this.ws;
    this.timer = setTimeout(() => {
      if (valid())
        this.fail(
          this.ports.connectionNotice?.("connectionFailed") ??
            "The lab did not answer in time. Try connecting again.",
        );
    }, 18000);
    ws.onopen = () => {
      if (!valid()) return;
      if (!canOpen()) return this.stop();
      try {
        this.send(
          {
            type: "session.start",
            provider,
            model_id: target.modelId,
            platform: this.ports.platform,
            capabilities: this.sessionTools.map((name) => ({
              name,
              version: 1,
            })),
            ...(this.ports.followNavigation
              ? { available: this.sceneContext().snapshot.actions }
              : {}),
            permission: permissions[provider],
            resume: mode === "resume",
            ...(this.ports.cameraCapable?.()
              ? { camera_version: 2 as const }
              : {}),
          },
          startEventId,
        );
      } catch {
        this.fail(
          this.ports.connectionNotice?.("connectionFailed") ??
            "The lab could not start this conversation. Try connecting again.",
        );
      }
    };
    ws.onmessage = (event) => {
      if (!valid()) return;
      if (event.data instanceof ArrayBuffer) {
        const { state, profile, outputMuted } = this.view;
        const continuous = profile?.playback_mode === "continuous";
        try {
          const pcm = this.compactAudio(ws)?.decode(event.data) ?? event.data;
          // Count transport progress even when local playback is muted.
          this.cameraClock?.received();
          this.ports.media.diagnostics?.received(pcm.byteLength);
          if (
            state !== "ready" ||
            !profile ||
            outputMuted ||
            this.interruptPending ||
            (profile.playback_mode === "tracked_items" && !this.playback.size)
          )
            return;
          this.ports.media.output(pcm, continuous);
        } catch {
          this.fail(
            "Audio playback failed. Check your audio device and connect again.",
          );
          return;
        }
        // Continuous PCM includes silence. Only captions identify speakers.
        if (!continuous && valid()) {
          this.modelOutput();
          this.history.message("assistant", "", true);
        }
        return;
      }
      try {
        const msg: unknown = JSON.parse(event.data);
        if (
          !isAssistantMessage(msg) ||
          msg.session_id !== this.session ||
          msg.generation !== g
        )
          throw Error("invalid_frame");
        // Auto-start only for the original Connect gesture, not a reattach or a repeated ready.
        if (msg.type === "session.ready")
          this.ports.media.diagnostics?.ready(
            target.modelId,
            mode === "resume",
          );
        const startMic =
          mode === "start-with-mic" &&
          msg.type === "session.ready" &&
          this.view.state === "connecting";
        this.receive(msg, g);
        if (startMic && valid()) void this.micOn(true);
      } catch {
        this.fail(
          this.ports.connectionNotice?.("callEnded") ??
            "The lab could not read a session update. Connect again to start a new conversation.",
        );
      }
    };
    ws.onerror = () => {}; // close carries the terminal disposition.
    ws.onclose = (e) => {
      if (!valid()) return;
      this.ports.media.diagnostics?.disconnected(e.code);
      clearTimeout(this.timer);
      this.ws = null;
      this.cameraOff();
      this.frameSlot.disconnect();
      this.micOff();
      this.playback.clear();
      this.interruptPending = false;
      this.ports.media.silence();
      if (e.code === 4404 && e.reason === "provider_unavailable")
        this.onUnavailable?.();
      // A dropped call temporarily owns its journal. Keep this explicit Connect
      // cancellable, without taking over a live call or replaying a turn.
      if (
        e.code === 4429 &&
        !waitedForGrace &&
        mode !== "resume" &&
        this.view.state === "connecting"
      ) {
        const grace = /^reattach_grace:(\d{1,5})$/.exec(e.reason);
        if (grace && Number(grace[1]) <= 12_000) {
          this.timer = setTimeout(
            () => {
              if (!this.live(g)) return;
              void this.connect(g, mode, target, true).catch(() => {
                if (this.live(g))
                  this.fail(
                    this.ports.connectionNotice?.("connectionFailed") ??
                      "Could not connect to the local lab. Try again.",
                  );
              });
            },
            Number(grace[1]) + 100,
          );
          return;
        }
      }
      if (this.view.state === "ready" && [1001, 1006, 1012].includes(e.code)) {
        this.signature = "";
        this.publish({ state: "reconnecting" });
        void this.connect(g, "resume", target).catch(() => {
          if (this.live(g))
            this.fail(
              this.ports.connectionNotice?.("callEnded") ??
                "The lab connection could not be restored. Connect again to start a new conversation.",
            );
        });
      } else {
        this.fail(
          closeNotice(
            e.code,
            e.reason,
            this.view.state === "connecting",
            assistantName(provider),
            this.ports.connectionNotice,
          ),
          [4001, 4401, 4403].includes(e.code),
        );
      }
    };
  }
  sendText(text: string) {
    const input = text.trim();
    const turnBased = this.view.profile?.conversation_mode === "turn_based";
    if (
      this.view.state !== "ready" ||
      this.view.profile?.supports_text === false ||
      (turnBased &&
        (this.view.textPending ||
          this.assistantResponding ||
          this.interruptPending)) ||
      !input ||
      input.length > 2048
    )
      return false;
    if (turnBased && this.playback.size) this.stopPlayback();
    this.context();
    if (!this.send({ type: "input.text", text: input })) return false;
    this.history.message("user", input);
    if (turnBased) this.publish({ textPending: true });
    return true;
  }
  toggleOutputMute() {
    if (
      this.view.state !== "ready" ||
      this.view.profile?.conversation_mode !== "full_duplex" ||
      !this.guard()
    )
      return;
    const outputMuted = !this.view.outputMuted;
    if (outputMuted) this.ports.media.silence();
    this.publish({ outputMuted });
  }
  private playbackReport(id: string, playedMs: number, interrupted: boolean) {
    if (!this.playback.delete(id)) return;
    const played_ms = Number.isFinite(playedMs)
      ? Math.max(0, Math.floor(playedMs))
      : 0;
    this.send({
      type: "playback.report",
      playback_id: id,
      played_ms,
      interrupted,
    });
    this.publish({});
  }
  private stopPlayback() {
    if (this.view.profile?.playback_mode !== "tracked_items") {
      this.ports.media.silence();
      return;
    }
    const positions = this.ports.media.interruptPlayback?.() ?? [];
    for (const { id, playedMs } of positions)
      this.playbackReport(id, playedMs, true);
    // A player without a confirmed clock has heard no confirmed samples.
    for (const id of this.playback) this.playbackReport(id, 0, true);
  }
  interrupt() {
    if (!this.view.canInterrupt || !this.guard()) return;
    // A completed response can still be audible. Don't cancel a later turn.
    if (this.assistantResponding || this.view.textPending) {
      this.interruptPending = this.send({ type: "response.interrupt" });
    }
    this.stopPlayback();
    this.publish({});
  }
  private modelOutput() {
    if (!this.assistantResponding) {
      this.assistantResponding = true;
      this.bargeObserved = false;
      this.speech?.answerStarted();
      this.history.modelStarted();
    }
  }
  private receive(msg: Frame, g: number) {
    const { profile } = this.view;
    switch (msg.type) {
      case "session.ready": {
        clearTimeout(this.timer);
        this.assistantResponding = false;
        const cameraLimits =
          msg.profile.supports_camera && this.ports.cameraCapable?.()
            ? (msg.camera ?? null)
            : null;
        const stream = msg.profile.playback_mode === "stream";
        const speechCamera =
          cameraLimits && msg.profile.camera_mode !== "continuous";
        if ((stream || speechCamera) && this.view.provider) {
          this.speech ??= new UserSpeechActivity(
            this.view.provider,
            (active) => {
              this.view.camera?.setSpeaking(active);
              // OpenAI history is keyed by provider utterance, not local VAD.
              if (!active || !stream) return;
              if (this.assistantResponding) this.bargeObserved = true;
              this.history.inputAudio();
            },
          );
        }
        this.publish({
          state: "ready",
          profile: msg.profile,
          textPending: false,
          cameraLimits,
        });
        // Android WebSocket doesn't report bufferedAmount. Only use the
        // uninterrupted GPT-Live audio clock, never a turn-based reply stream.
        this.cameraClock =
          cameraLimits &&
          this.view.provider === "openai_live" &&
          this.ws &&
          this.compactAudio(this.ws)
            ? new CameraAudioClock()
            : undefined;
        for (const id of msg.reconcile)
          this.report(
            id,
            this.executor?.receipt(id) ??
              Promise.resolve({
                status: "outcome_unknown",
                code: "unconfirmed",
              }),
            g,
          );
        this.context();
        break;
      }
      case "session.recovering":
        if (this.view.state !== "ready" || !profile?.supports_recovery)
          throw Error("invalid_recovery");
        this.publish({ state: "recovering" });
        this.micSent = false;
        this.micOff();
        this.cameraOff();
        this.frameSlot.disconnect();
        this.stopPlayback();
        this.signature = "";
        break;
      case "session.recovered":
        if (this.view.state !== "recovering") throw Error("invalid_recovery");
        this.history.responseEnded(false);
        this.publish({ state: "ready", textPending: false });
        this.context();
        this.ports.notice(
          this.ports.connectionNotice?.("callRestored") ??
            `Reconnected to ${assistantName(this.view.provider)}. Earlier conversation may be lost. The microphone and camera are off.`,
        );
        break;
      case "playback.item": {
        if (
          this.view.state !== "ready" ||
          profile?.playback_mode !== "tracked_items"
        )
          throw Error("invalid_playback");
        const socket = this.ws;
        this.playback.add(msg.playback_id);
        if (this.interruptPending) {
          this.playbackReport(msg.playback_id, 0, true);
          break;
        }
        this.modelOutput();
        this.ports.media.beginPlaybackItem?.(
          msg.playback_id,
          (id, playedMs) => {
            if (this.live(g) && this.ws === socket)
              this.playbackReport(id, playedMs, false);
          },
        );
        this.publish({});
        break;
      }
      case "tool.call":
        if (this.view.state !== "ready") break;
        if (this.interruptPending && clientTools.includes(msg.action.name)) {
          this.send({
            type: "tool.result",
            call_id: msg.call_id,
            result: { status: "cancelled", code: "cancelled" },
          });
          break;
        }
        // Native tools in a duplex stream do not open a response turn.
        if (
          profile?.tool_mode === "native" &&
          profile.conversation_mode === "turn_based"
        )
          this.modelOutput();
        this.recordTool(msg.call_id, msg.action);
        // Server-owned calls appear in the timeline but are never executed on the device.
        if (clientTools.includes(msg.action.name) && this.executor)
          this.report(msg.call_id, this.executor.execute(msg), g);
        break;
      case "tool.result":
        this.recordTool(msg.call_id, undefined, msg.result);
        break;
      case "camera.receipt":
        this.view.camera?.acknowledge(msg.frame_id, msg.status);
        this.frameSlot.receipt(msg.frame_id);
        this.history.receipt(msg.frame_id, msg.status);
        break;
      case "user.speech":
        if (profile?.playback_mode === "tracked_items" && msg.active) {
          if (this.playback.size) this.stopPlayback();
          if (msg.utterance_id)
            this.history.utterance("user", msg.utterance_id);
        }
        if (this.micSent) this.speech?.remote(msg.active, msg.audio_offset_ms);
        break;
      case "tool.cancel":
        this.executor?.cancel(msg.call_id);
        break;
      case "transcript.delta":
        if (this.view.state !== "ready") break;
        if (msg.role === "assistant" && this.interruptPending) break;
        if (msg.utterance_id) {
          this.history.utterance(msg.role, msg.utterance_id, msg.text);
        } else {
          if (profile?.conversation_mode === "full_duplex")
            throw Error("missing_utterance");
          if (msg.role === "assistant") this.modelOutput();
          this.history.message(msg.role, msg.text, msg.role === "user");
        }
        break;
      case "speech.done":
        if (profile?.playback_mode !== "continuous") this.ports.media.flush();
        break;
      case "response.done":
      case "response.interrupted": {
        if (profile?.conversation_mode !== "turn_based") break;
        const interrupted = msg.type === "response.interrupted";
        if (interrupted) {
          this.stopPlayback();
          // Only a Gemini interruption of a current reply can stand in for
          // START. A late terminal must not reopen a finished camera turn.
          if (
            profile?.playback_mode === "stream" &&
            this.assistantResponding &&
            this.micSent &&
            !this.bargeObserved
          )
            this.speech?.remote(true);
        } else this.ports.media.flush();
        this.assistantResponding = false;
        this.interruptPending = false;
        this.history.responseEnded(interrupted);
        this.publish({ textPending: false });
        this.context();
        break;
      }
      case "session.lost":
        this.fail(
          this.ports.connectionNotice?.("callEnded") ??
            `The ${assistantName(this.view.provider)} connection ended. Connect again to start a new conversation.`,
        );
        break;
      default:
        throw Error("invalid_direction");
    }
  }
  private recordTool(id: string, action?: Call["action"], output?: Outcome) {
    if (output) {
      this.ports.observeResult?.(output);
      if (this.ports.followNavigation) this.refreshScene();
    }
    this.history.tool(id, action, output);
  }
  private report(id: string, promise: Promise<Outcome>, g: number) {
    const socket = this.ws;
    void promise
      .then((result) => {
        if (!this.live(g)) return;
        this.recordTool(id, undefined, result);
        // A reattached socket reconciles the same pending receipt itself.
        if (socket === this.ws && this.view.state === "ready")
          this.send({ type: "tool.result", call_id: id, result });
        // Do not append an extra context turn between a tool response and the model's continuation.
      })
      .catch(() => {
        if (this.live(g))
          this.fail(
            "The tool result could not be sent. Connect again to start a new conversation.",
          );
      });
  }
  private context() {
    if (
      this.view.state !== "ready" ||
      !this.guard() ||
      !this.sessionTools.length
    )
      return;
    const { snapshot } = this.sceneContext();
    const signature = JSON.stringify({
      ...snapshot,
      revision: 0,
      observed_ms: 0,
    });
    if (signature === this.signature) return;
    try {
      if (
        this.send({
          type: "context.update",
          snapshot: { ...snapshot, revision: ++this.snapshotRevision },
        })
      ) {
        this.signature = signature;
        this.publish({ actions: snapshot.actions });
      }
    } catch {
      this.fail(
        this.ports.connectionNotice?.("callEnded") ??
          "The lab could not share the updated lesson. Connect again to start a new conversation.",
      );
    }
  }
  cameraOn() {
    const { cameraLimits: limits, provider } = this.view;
    if (
      this.view.state !== "ready" ||
      this.view.camera ||
      !provider ||
      !limits ||
      !this.guard()
    )
      return;
    const generation = this.generation,
      socket = this.ws;
    const available = () =>
      this.live(generation) &&
      socket === this.ws &&
      socket?.readyState === 1 &&
      this.view.state === "ready" &&
      this.view.camera === capture;
    const capture: CameraCapture = new CameraCapture(limits, this.frameSlot, {
      mode: this.view.profile?.camera_mode,
      clock: this.cameraClock,
      trace: (phase) => this.ports.media.diagnostics?.camera?.(phase),
      available,
      writable: () => (socket?.bufferedAmount ?? 0) <= 4096,
      start: () => {
        if (
          !available() ||
          !this.send({
            type: "camera.start",
            permission: cameraPermissions[provider],
          })
        )
          return false;
        this.publish({ cameraSharing: true });
        return true;
      },
      frame: (id, jpeg, width, height) => {
        if (!available()) return false;
        if (
          !this.send(
            { type: "input.image", mime_type: "image/jpeg", data: jpeg },
            id,
          )
        )
          return false;
        this.history.sent(id, jpeg, width, height);
        return true;
      },
      failed: (revoked) => {
        if (this.view.camera !== capture) return;
        if (revoked) this.stop();
        else this.cameraOff();
        this.ports.notice(
          revoked
            ? "Camera permission or visibility changed. The session stopped."
            : "Camera sharing stopped. Check access and the local connection.",
        );
      },
    });
    capture.setSpeaking(this.speech?.active ?? false);
    this.publish({ camera: capture, cameraSharing: false });
  }
  cameraOff() {
    const capture = this.view.camera;
    if (!capture) return;
    const started = capture.release();
    this.history.cameraClosed();
    this.publish({ camera: null, cameraSharing: false });
    if (started) {
      try {
        this.send({ type: "camera.stop" });
      } catch {
        this.ws?.close(1000);
      }
    }
  }
  async micOn(permissionChecked = false) {
    if (
      this.view.state !== "ready" ||
      this.ws?.readyState !== 1 ||
      this.view.mic ||
      this.view.micStarting ||
      !this.guard()
    )
      return;
    const g = this.generation,
      epoch = ++this.captureEpoch;
    this.publish({ micStarting: true });
    this.context();
    if (!this.live(g) || epoch !== this.captureEpoch) return;
    try {
      if (!permissionChecked && this.ports.media.requestMicrophonePermission) {
        const granted = await this.ports.media.requestMicrophonePermission();
        if (!this.live(g) || epoch !== this.captureEpoch) return;
        if (!granted) throw Error("microphone_denied");
      }
      let sentRoute: boolean | undefined;
      await this.ports.media.capture(
        (data) => {
          const ws = this.ws;
          if (
            !this.live(g) ||
            epoch !== this.captureEpoch ||
            this.view.state !== "ready" ||
            ws?.readyState !== 1 ||
            !data.byteLength ||
            data.byteLength % 2
          )
            return;
          for (
            let pos = 0;
            pos < data.byteLength &&
            (ws.bufferedAmount ?? 0) < 65536 + this.frameSlot.imageWireBytes;
            pos += 32768
          ) {
            // Report the actual route before its first PCM, also after mic restart.
            const { speakerphone } = this.ports.media;
            if (
              this.view.provider === "openai" &&
              this.ports.platform === "mobile" &&
              speakerphone !== undefined &&
              speakerphone !== sentRoute
            ) {
              if (!this.send({ type: "input.route", speakerphone })) return;
              sentRoute = speakerphone;
            }
            const chunk =
              data.byteLength <= 32768 ? data : data.slice(pos, pos + 32768);
            const packet =
              this.compactAudio(ws)?.encode(
                chunk,
                this.view.provider === "openai_live",
              ) ?? chunk;
            ws.send(packet);
            this.ports.media.diagnostics?.sent(
              chunk.byteLength,
              ws.bufferedAmount,
              packet.byteLength,
            );
            this.micSent = true;
            this.speech?.pcm(
              chunk,
              this.assistantResponding || !!this.ports.media.playing?.(),
            );
          }
        },
        (reason) => {
          if (!this.live(g) || epoch !== this.captureEpoch) return;
          if (reason === "capture") {
            this.micOff();
            this.ports.notice(
              "Microphone unavailable. Tap the mic to try again.",
            );
            return;
          }
          this.stop();
          this.ports.notice(
            "Microphone access changed. The conversation ended.",
          );
        },
        this.ports.platform === "mobile" && this.view.provider === "gemini"
          ? 40
          : undefined,
      );
      if (this.live(g) && epoch === this.captureEpoch)
        this.publish({ mic: true, micStarting: false });
    } catch {
      if (this.live(g) && epoch === this.captureEpoch) {
        this.micOff();
        this.ports.notice(
          "Could not turn on the microphone. Check microphone access and try again.",
        );
      }
    }
  }
  micOff() {
    this.captureEpoch++;
    this.speech?.micOff();
    this.ports.media.releaseCapture();
    if (this.view.mic || this.view.micStarting)
      this.publish({ mic: false, micStarting: false });
    if (this.micSent) {
      this.micSent = false;
      this.send({ type: "input.end" });
    }
  }
  private fail(message: string, clearHistory = false) {
    const retain = !clearHistory && this.guard();
    const unconfirmed =
      retain &&
      this.view.timeline.some((row) => row.kind === "tool" && !row.output);
    this.end(retain);
    this.ports.notice(
      unconfirmed ? `${message} A tool result was not confirmed.` : message,
    );
  }
  stop() {
    this.end(false);
  }
  private end(retain: boolean) {
    // A retired runtime must not send content, including context or pending results.
    this.unwatchOffer?.();
    this.unwatchOffer = undefined;
    this.localCheck?.abort();
    this.localCheck = null;
    this.cameraOff();
    this.frameSlot.disconnect();
    const ws = this.ws;
    if (ws?.readyState === 1 && this.guard()) {
      try {
        this.send({ type: "session.stop" });
      } catch {}
    }
    this.ws = null;
    this.generation++;
    this.guard = () => false;
    clearTimeout(this.timer);
    clearTimeout(this.contextTimer);
    this.contextTimer = undefined;
    // Even a read-only trace must disappear when its account/backend is retired.
    const timeline = this.history.finish(retain);
    if (!timeline.length) {
      this.off?.();
      this.off = undefined;
    }
    this.executor?.retire();
    this.executor = null;
    this.playback.clear();
    this.interruptPending = false;
    this.onUnavailable = undefined;
    this.micOff();
    this.ports.media.close();
    ws?.close(1000);
    this.session = "";
    this.speech = undefined;
    this.cameraClock = undefined;
    this.assistantResponding = false;
    this.sessionTools = [];
    this.ports.onSessionEnd?.();
    this.publish({
      ...idle(),
      actions: this.ports.readContext().snapshot.actions,
      selected: this.selected,
      timeline,
    });
  }
}
