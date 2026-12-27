import type { ComponentType, RefObject } from "react";
import type { MessageDescriptor, MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { ForwardArrowIcon } from "../ui/DirectionalIcons";
import {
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
  time: number;
  message: MessageDescriptor;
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

const STATUS_LABELS: Record<ConversationLoopStatus, MessageKey> = {
  idle: "voice:lab.loopWeb.ready",
  recording: "voice:lab.loop.statuses.recording",
  transcribing: "voice:lab.loop.statuses.transcribing",
  thinking: "voice:lab.loopWeb.preparingReply",
  synthesizing: "voice:lab.loopWeb.preparingSpeech",
  playing: "voice:lab.loopWeb.playingReply",
  error: "voice:lab.loopWeb.needsAttention",
};

export function ConversationLoopSurface({
  actions,
  audioPlayerRef,
  state,
}: ConversationLoopSurfaceProps) {
  const { formatMessage, formatter, t } = useI18n();

  return (
    <div className="animate-in grid grid-cols-1 gap-6 fade-in duration-500 zoom-in-95 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-1">
        <Card className="border-s-4 border-s-action-primary-bg bg-surface-raised p-6">
          <h2 className="mb-6 flex items-center gap-2 font-serif text-xl font-bold text-text-primary">
            <RefreshCw className="animate-spin-slow text-action-primary-bg" />
            {t("voice:lab.loopWeb.title")}
          </h2>

          <div className="mb-8 space-y-4">
            <div>
              <label className="mb-1 block font-mono text-xs text-text-muted">
                {t("voice:lab.common.transcriptionService")}
              </label>
              <select
                aria-label={t("voice:lab.common.transcriptionService")}
                value={state.sttProvider}
                onChange={(event) =>
                  actions.changeSttProvider(event.target.value)
                }
                className="w-full rounded border border-border bg-surface-canvas p-2 font-mono text-sm text-text-primary outline-none focus:border-action-primary-bg"
              >
                <option value="deepgram">
                  {t("voice:lab.loopWeb.deepgramProvider")}
                </option>
                <option value="google">
                  {t("voice:lab.loopWeb.googleProvider")}
                </option>
              </select>
            </div>

            <p className="font-mono text-xs text-text-muted">
              {t("voice:lab.loopWeb.playbackDescription")}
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
                {t(
                  state.isRecording
                    ? "voice:lab.loopWeb.stopRecording"
                    : "voice:lab.loopWeb.startConversation",
                )}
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
              {t(STATUS_LABELS[state.status])}
            </span>
          </div>
        </Card>

        <audio ref={audioPlayerRef} className="hidden" controls />
      </div>

      <div className="space-y-6 lg:col-span-2">
        <div className="relative flex items-center justify-between overflow-hidden rounded-lg border border-border bg-surface-raised/50 px-4 py-8">
          <div className="absolute inset-0 bg-[linear-gradient(to_right,color-mix(in_srgb,var(--color-border-default)_12%,transparent)_1px,transparent_1px),linear-gradient(to_bottom,color-mix(in_srgb,var(--color-border-default)_12%,transparent)_1px,transparent_1px)] bg-[size:24px_24px] opacity-5" />

          <FlowStep
            icon={Mic}
            label={t("voice:lab.loopWeb.listen")}
            active={state.status === "recording"}
          />
          <Arrow active={state.status === "transcribing"} />
          <FlowStep
            icon={Bot}
            label={t("voice:lab.loopWeb.prepareReply")}
            active={state.status === "thinking"}
          />
          <Arrow active={state.status === "synthesizing"} />
          <FlowStep
            icon={Volume2}
            label={t("voice:lab.loopWeb.speak")}
            active={state.status === "playing"}
          />
        </div>

        <Card className="flex min-h-[400px] flex-1 flex-col border border-border bg-surface-canvas p-4 font-mono text-sm">
          <div className="custom-scrollbar max-h-[500px] flex-1 space-y-4 overflow-y-auto pe-2">
            {state.logs.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-text-muted opacity-30">
                <MessageSquare size={48} className="mb-4" />
                <p>{t("voice:lab.loopWeb.readyToStart")}</p>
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
                  {formatter.formatInstant(log.time, { timeStyle: "medium" })}
                </span>
                <span>
                  {log.type === "process" ? (
                    <Loader2 size={12} className="me-2 inline animate-spin" />
                  ) : null}
                  {formatMessage(log.message)}
                </span>
              </div>
            ))}
          </div>

          {state.transcript || state.response ? (
            <div className="mt-4 space-y-4 border-t border-border pt-4">
              {state.transcript ? (
                <div className="rounded border-s-2 border-status-info-fg bg-surface-raised p-3">
                  <div className="mb-1 text-xs font-bold text-status-info-fg">
                    {t("voice:lab.agent.roles.you")}
                  </div>
                  <p className="text-text-primary">{state.transcript}</p>
                </div>
              ) : null}
              {state.response ? (
                <div className="rounded border-s-2 border-action-primary-bg bg-surface-raised p-3">
                  <div className="mb-1 text-xs font-bold text-action-primary-bg">
                    {t("voice:lab.agent.roles.coach")}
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
    <ForwardArrowIcon
      className={`absolute -right-2 -top-2.5 ${active ? "text-action-primary-bg" : "text-border"}`}
      size={16}
    />
  </div>
);
