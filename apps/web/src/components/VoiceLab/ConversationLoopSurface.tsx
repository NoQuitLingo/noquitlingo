import type { ComponentType, RefObject } from "react";
import {
  ArrowRight,
  Bot,
  Loader2,
  MessageSquare,
  Mic,
  RefreshCw,
  Square,
  Volume2,
} from "lucide-react";

import { Button, Card } from "../ui";

export type ConversationLoopLogType =
  "info" | "success" | "process" | "warning" | "error";

export type ConversationLoopStatus =
  | "idle"
  | "recording"
  | "transcribing"
  | "thinking"
  | "synthesizing"
  | "playing"
  | "error";

export interface ConversationLoopLog {
  time: string;
  message: string;
  type: ConversationLoopLogType;
}

export type ConversationLoopSurfaceState = {
  isProcessing: boolean;
  isRecording: boolean;
  logs: ConversationLoopLog[];
  response: string;
  status: ConversationLoopStatus;
  sttProvider: string;
  transcript: string;
};

export type ConversationLoopSurfaceActions = {
  changeSttProvider: (provider: string) => void;
  toggleRecording: () => void;
};

export type ConversationLoopSurfaceProps = {
  actions: ConversationLoopSurfaceActions;
  audioPlayerRef: RefObject<HTMLAudioElement | null>;
  state: ConversationLoopSurfaceState;
};

interface FlowStepProps {
  icon: ComponentType<{ size?: number }>;
  label: string;
  active: boolean;
}

interface ArrowProps {
  active: boolean;
}

const STATUS_LABELS: Record<ConversationLoopStatus, string> = {
  idle: "Ready",
  recording: "Recording",
  transcribing: "Transcribing",
  thinking: "Preparing reply",
  synthesizing: "Preparing speech",
  playing: "Playing reply",
  error: "Needs attention",
};

export function ConversationLoopSurface({
  actions,
  audioPlayerRef,
  state,
}: ConversationLoopSurfaceProps) {
  return (
    <div className="animate-in grid grid-cols-1 gap-6 fade-in duration-500 zoom-in-95 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-1">
        <Card className="border-l-4 border-l-action-primary-bg bg-surface-raised p-6">
          <h2 className="mb-6 flex items-center gap-2 font-serif text-xl font-bold text-text-primary">
            <RefreshCw className="animate-spin-slow text-action-primary-bg" />
            Conversation Practice
          </h2>

          <div className="mb-8 space-y-4">
            <div>
              <label className="mb-1 block font-mono text-xs text-text-muted">
                Transcription service
              </label>
              <select
                aria-label="Transcription service"
                value={state.sttProvider}
                onChange={(event) =>
                  actions.changeSttProvider(event.target.value)
                }
                className="w-full rounded border border-border bg-surface-canvas p-2 font-mono text-sm text-text-primary outline-none focus:border-action-primary-bg"
              >
                <option value="deepgram">Deepgram (Nova-2)</option>
                <option value="google">Google (Gemini)</option>
              </select>
            </div>

            <p className="font-mono text-xs text-text-muted">
              Speech playback uses the voice selected in service settings.
            </p>
          </div>

          <div className="flex justify-center">
            <Button
              onClick={actions.toggleRecording}
              disabled={state.isProcessing && !state.isRecording}
              className={`relative h-16 w-full overflow-hidden text-lg font-bold tracking-widest transition-all duration-300 ${
                state.isRecording
                  ? "bg-status-error-fg text-text-primary shadow-[0_0_20px_rgba(var(--color-status-error-fg-rgb),0.4)] hover:bg-status-error-fg/90"
                  : "bg-action-primary-bg text-text-inverse shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.4)] hover:bg-action-primary-bg/90"
              }`}
            >
              <div className="z-10 flex items-center gap-3">
                {state.isRecording ? <Square fill="currentColor" /> : <Mic />}
                {state.isRecording ? "STOP RECORDING" : "START CONVERSATION"}
              </div>

              {state.isRecording ? (
                <span className="absolute inset-0 animate-pulse rounded-md bg-surface-raised/20" />
              ) : null}
            </Button>
          </div>

          <div className="mt-6 flex items-center justify-center gap-2 font-mono text-sm">
            <div
              aria-hidden="true"
              className={`h-3 w-3 rounded-full ${
                state.status === "idle"
                  ? "bg-category-audiobook-bg"
                  : state.status === "recording"
                    ? "animate-pulse bg-status-error-fg"
                    : state.status === "error"
                      ? "bg-status-error-fg"
                      : "animate-bounce bg-action-primary-bg"
              }`}
            />
            <span className="uppercase text-text-muted">
              {STATUS_LABELS[state.status]}
            </span>
          </div>
        </Card>

        <audio ref={audioPlayerRef} className="hidden" controls />
      </div>

      <div className="space-y-6 lg:col-span-2">
        <div className="relative flex items-center justify-between overflow-hidden rounded-lg border border-border bg-surface-raised/50 px-4 py-8">
          <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(var(--color-border-default-rgb),0.12)_1px,transparent_1px),linear-gradient(to_bottom,rgba(var(--color-border-default-rgb),0.12)_1px,transparent_1px)] bg-[size:24px_24px] opacity-5" />

          <FlowStep
            icon={Mic}
            label="Listen"
            active={state.status === "recording"}
          />
          <Arrow active={state.status === "transcribing"} />
          <FlowStep
            icon={Bot}
            label="Prepare Reply"
            active={state.status === "thinking"}
          />
          <Arrow active={state.status === "synthesizing"} />
          <FlowStep
            icon={Volume2}
            label="Speak"
            active={state.status === "playing"}
          />
        </div>

        <Card className="flex min-h-[400px] flex-1 flex-col border border-border bg-surface-canvas p-4 font-mono text-sm">
          <div className="custom-scrollbar max-h-[500px] flex-1 space-y-4 overflow-y-auto pr-2">
            {state.logs.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-text-muted opacity-30">
                <MessageSquare size={48} className="mb-4" />
                <p>Ready to start a conversation…</p>
              </div>
            ) : null}

            {state.logs.map((log, index) => (
              <div
                key={`${log.time}-${index}`}
                className={`flex gap-3 fade-in ${
                  log.type === "error"
                    ? "text-status-error-fg"
                    : log.type === "success"
                      ? "text-action-primary-bg"
                      : log.type === "process"
                        ? "text-status-info-fg"
                        : log.type === "warning"
                          ? "text-status-warning-fg"
                          : "text-text-muted"
                }`}
              >
                <span className="mt-0.5 select-none text-xs opacity-50">
                  {log.time}
                </span>
                <span>
                  {log.type === "process" ? (
                    <Loader2 size={12} className="mr-2 inline animate-spin" />
                  ) : null}
                  {log.message}
                </span>
              </div>
            ))}
          </div>

          {state.transcript || state.response ? (
            <div className="mt-4 space-y-4 border-t border-border pt-4">
              {state.transcript ? (
                <div className="rounded border-l-2 border-status-info-fg bg-surface-raised p-3">
                  <div className="mb-1 text-xs font-bold text-status-info-fg">
                    YOU
                  </div>
                  <p className="text-text-primary">{state.transcript}</p>
                </div>
              ) : null}
              {state.response ? (
                <div className="rounded border-l-2 border-action-primary-bg bg-surface-raised p-3">
                  <div className="mb-1 text-xs font-bold text-action-primary-bg">
                    COACH
                  </div>
                  <p className="text-text-primary">{state.response}</p>
                </div>
              ) : null}
            </div>
          ) : null}
        </Card>
      </div>
    </div>
  );
}

const FlowStep = ({ icon: Icon, label, active }: FlowStepProps) => (
  <div
    className={`z-10 flex flex-col items-center gap-2 transition-all duration-500 ${active ? "scale-110" : "opacity-40"}`}
  >
    <div
      className={`rounded-full border-2 p-4 ${active ? "border-action-primary-bg bg-action-primary-bg/10 text-action-primary-bg shadow-[0_0_15px_rgb(var(--color-action-primary-bg-rgb)/0.3)]" : "border-text-muted text-text-muted"}`}
    >
      <Icon size={24} />
    </div>
    <span
      className={`text-xs font-bold uppercase tracking-wider ${active ? "text-action-primary-bg" : "text-text-muted"}`}
    >
      {label}
    </span>
  </div>
);

const Arrow = ({ active }: ArrowProps) => (
  <div
    className={`relative mx-4 h-0.5 flex-1 ${active ? "bg-action-primary-bg/50" : "bg-border"}`}
  >
    {active ? (
      <div className="absolute inset-0 animate-progress-bar bg-action-primary-bg" />
    ) : null}
    <ArrowRight
      className={`absolute -right-2 -top-2.5 ${active ? "text-action-primary-bg" : "text-border"}`}
      size={16}
    />
  </div>
);
