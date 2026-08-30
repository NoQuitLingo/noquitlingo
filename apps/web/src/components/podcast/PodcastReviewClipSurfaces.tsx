import { useId, useState } from "react";
import type { PodcastClipPlanResponse } from "@lumoralingo/api";
import {
  usePodcastClipPlan,
  type UsePodcastClipPlanResult,
} from "@lumoralingo/shared";
import {
  Check,
  CloudUpload,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  AlertTriangle,
  Headphones,
  Info,
  ListMusic,
  Loader2,
  Play,
  RotateCcw,
  Scissors,
  Sparkles,
} from "lucide-react";

import { Button } from "../ui";
import {
  PODCAST_CLIP_COVERAGE_STEPS,
  getPodcastClipPlanSnapshot,
  type PodcastClipCoverage,
  type PodcastClipPlanSnapshot,
} from "./podcastClipPlan";

export type PodcastClipPlanSaveState = "idle" | "saving" | "saved";
export type {
  PodcastClipCoverage,
  PodcastClipPlanSnapshot,
} from "./podcastClipPlan";

const WAVEFORM_HEIGHTS = [
  28, 52, 76, 44, 88, 64, 36, 72, 48, 82, 56, 32, 68, 92, 58, 40, 74, 50,
] as const;

export function PodcastClipButton({
  clipped,
  onToggle,
  showCoachmark = false,
}: {
  clipped: boolean;
  onToggle: () => void;
  showCoachmark?: boolean;
}) {
  const label = clipped ? "Remove this clip" : "Clip this moment (C)";

  return (
    <div className="relative inline-flex">
      <button
        type="button"
        aria-label={label}
        aria-pressed={clipped}
        title={label}
        onClick={onToggle}
        className={`inline-flex h-11 w-11 items-center justify-center rounded-xl border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas ${
          clipped
            ? "border-action-primary-bg/45 bg-action-primary-bg/10 text-action-primary-bg"
            : "border-border bg-surface-card text-text-muted hover:border-border-hover hover:bg-surface-raised hover:text-text-primary"
        }`}
      >
        <Scissors className="h-[18px] w-[18px]" />
      </button>

      {showCoachmark ? (
        <div className="absolute right-0 top-[calc(100%+0.5rem)] z-20 w-max max-w-52 rounded-xl border border-border bg-surface-inverse px-3 py-2 text-xs leading-5 text-text-inverse shadow-xl">
          Clip this moment · <kbd className="font-mono">C</kbd>
        </div>
      ) : null}
    </div>
  );
}

export function PodcastClipPlanTrigger({
  candidateCount,
  active,
  onClick,
}: {
  candidateCount: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label="Open Clip Plan"
      aria-pressed={active}
      title="Clip Plan"
      onClick={onClick}
      className={`relative inline-flex h-7 w-7 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 ${
        active
          ? "border-action-primary-bg/35 bg-action-primary-bg/10 text-action-primary-bg"
          : "border-border text-text-muted hover:bg-surface-raised hover:text-text-primary"
      }`}
    >
      <Scissors className="h-3.5 w-3.5" />
      {candidateCount > 0 ? (
        <span className="absolute -right-1.5 -top-1.5 min-w-4 rounded-full bg-action-primary-bg px-1 text-center text-[9px] font-semibold leading-4 text-text-inverse">
          {candidateCount > 99 ? "99+" : candidateCount}
        </span>
      ) : null}
    </button>
  );
}

export function PodcastClipPlan({
  totalCandidates,
  manualClipCount,
  coverage,
  onCoverageChange,
  saveState = "idle",
  onSave,
}: {
  totalCandidates: number;
  manualClipCount: number;
  coverage: PodcastClipCoverage;
  onCoverageChange: (coverage: PodcastClipCoverage) => void;
  saveState?: PodcastClipPlanSaveState;
  onSave: (snapshot: PodcastClipPlanSnapshot) => void;
}) {
  const rangeId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const snapshot = getPodcastClipPlanSnapshot({
    totalCandidates,
    manualClipCount,
    coverage,
  });
  const automaticSelectionCount = Math.max(
    0,
    snapshot.clipCount - snapshot.manualClipCount,
  );

  return (
    <section
      aria-labelledby={`${rangeId}-title`}
      className="rounded-2xl border border-border bg-surface-canvas/70 p-3 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-action-primary-bg/10 text-action-primary-bg">
          <Sparkles className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h3
            id={`${rangeId}-title`}
            className="text-sm font-semibold text-text-primary"
          >
            Create review clips
          </h3>
          <p className="mt-0.5 text-[11px] leading-4 text-text-secondary">
            {totalCandidates} useful moments · repeats merged
          </p>
        </div>
        <button
          type="button"
          aria-label="Why these moments were selected"
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((open) => !open)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45"
        >
          <Info className="h-4 w-4" />
        </button>
      </div>

      {detailsOpen ? (
        <div className="mt-3 rounded-xl border border-border-subtle bg-surface-card px-3 py-2 text-[11px] leading-5 text-text-secondary">
          Strong moments combine replay, slower playback, lookups, saves, and
          unclear marks. Moments added with Clip are always kept.
        </div>
      ) : null}

      <div className="mt-4">
        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor={rangeId}
            className="text-[11px] font-semibold uppercase tracking-[0.16em] text-text-secondary"
          >
            Coverage
          </label>
          <span className="text-xs font-semibold text-text-primary">
            {snapshot.coverageLabel}
          </span>
        </div>
        <input
          id={rangeId}
          type="range"
          min={0}
          max={3}
          step={1}
          value={coverage}
          disabled={saveState !== "idle"}
          onChange={(event) =>
            onCoverageChange(
              Number(event.currentTarget.value) as PodcastClipCoverage,
            )
          }
          className="mt-3 h-2 w-full cursor-pointer accent-action-primary-bg disabled:cursor-default disabled:opacity-55"
          aria-valuetext={`${snapshot.coverageLabel}, ${snapshot.clipCount} clips`}
        />
        <div className="mt-1 grid grid-cols-4 text-center text-[9px] text-text-secondary">
          {PODCAST_CLIP_COVERAGE_STEPS.map((step) => (
            <span key={step.label}>{step.label}</span>
          ))}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-border-subtle bg-surface-card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-[0.14em] text-text-secondary">
            Save
          </div>
          <div className="mt-1 text-lg font-semibold text-text-primary">
            {snapshot.clipCount} clips
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-surface-card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-[0.14em] text-text-secondary">
            First pass
          </div>
          <div className="mt-1 text-lg font-semibold text-text-primary">
            ~{snapshot.estimatedMinutes} min
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2 text-[11px] leading-4 text-text-secondary">
        <Scissors className="h-3.5 w-3.5 shrink-0 text-action-primary-bg" />
        <span>
          {snapshot.manualClipCount} manual clips + {automaticSelectionCount}{" "}
          strongest signals
        </span>
      </div>

      <Button
        type="button"
        fullWidth
        className="mt-3"
        isLoading={saveState === "saving"}
        disabled={snapshot.clipCount === 0 || saveState === "saved"}
        icon={saveState === "saved" ? Check : undefined}
        onClick={() => onSave(snapshot)}
      >
        {saveState === "saved"
          ? `${snapshot.clipCount} clips saved`
          : `Save ${snapshot.clipCount} clips`}
      </Button>
      <p className="mt-2 text-center text-[10px] leading-4 text-text-secondary">
        Saved as new. Scheduling starts after the first answer.
      </p>
    </section>
  );
}

export function PodcastClipPlanController({
  episodeId,
  sessionKey,
  onSaved,
}: {
  episodeId: string | number;
  sessionKey: string;
  onSaved?: (plan: PodcastClipPlanResponse) => void;
}) {
  const controller = usePodcastClipPlan({ episodeId, sessionKey, onSaved });
  return <PodcastClipPlanControllerView controller={controller} />;
}

export function PodcastClipPlanControllerView({
  controller,
}: {
  controller: UsePodcastClipPlanResult;
}) {
  const { data, actions } = controller;
  const errorMessage = data.error
    ? data.error instanceof Error
      ? data.error.message
      : "Could not build Clip Plan"
    : null;

  if (errorMessage && !data.plan) {
    return (
      <div className="rounded-xl border border-status-error-fg/25 bg-status-error-fg/5 px-3 py-2 text-[11px] leading-5 text-status-error-fg">
        {errorMessage}
      </div>
    );
  }

  if (data.loading || !data.plan) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface-card px-3 py-2 text-[11px] text-text-secondary">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Finding useful moments…
      </div>
    );
  }

  return (
    <>
      <PodcastClipPlan
        totalCandidates={data.plan.candidate_count}
        manualClipCount={data.plan.manual_count}
        coverage={data.coverage}
        onCoverageChange={actions.setCoverage}
        saveState={data.saveState}
        onSave={() => void actions.save()}
      />
      {errorMessage ? (
        <p className="mt-2 text-[11px] leading-5 text-status-error-fg">
          {errorMessage}
        </p>
      ) : null}
    </>
  );
}

export function PodcastReviewInventorySummary({
  dueCount,
  readyCount,
  pendingSyncCount = 0,
  uploadFailedCount = 0,
  syncDetailsVisible = false,
  onStartDue,
  onStartNew,
  onToggleSyncDetails,
  onRetrySync,
}: {
  dueCount: number;
  readyCount: number;
  pendingSyncCount?: number;
  uploadFailedCount?: number;
  syncDetailsVisible?: boolean;
  onStartDue?: () => void;
  onStartNew?: () => void;
  onToggleSyncDetails?: () => void;
  onRetrySync?: () => void;
}) {
  return (
    <section
      aria-label="Podcast review availability"
      className="mt-5 space-y-2"
    >
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onStartDue}
          disabled={dueCount === 0}
          className="group flex min-h-20 items-center gap-3 rounded-2xl border border-border bg-surface-card px-3 py-3 text-left shadow-sm transition-colors hover:border-border-hover hover:bg-surface-raised disabled:cursor-default disabled:opacity-55"
        >
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-status-warning-fg/10 text-status-warning-fg">
            <RotateCcw className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <strong className="block text-xl font-semibold text-text-primary">
              {dueCount}
            </strong>
            <span className="block text-xs text-text-secondary">Due</span>
          </span>
          <ChevronRight className="h-4 w-4 text-text-muted transition-transform group-hover:translate-x-0.5" />
        </button>

        <button
          type="button"
          onClick={onStartNew}
          disabled={readyCount === 0}
          className="group flex min-h-20 items-center gap-3 rounded-2xl border border-border bg-surface-card px-3 py-3 text-left shadow-sm transition-colors hover:border-action-primary-bg/35 hover:bg-action-primary-bg/5 disabled:cursor-default disabled:opacity-55"
        >
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-action-primary-bg/10 text-action-primary-bg">
            <Play className="h-4 w-4 fill-current" />
          </span>
          <span className="min-w-0 flex-1">
            <strong className="block text-xl font-semibold text-text-primary">
              {readyCount}
            </strong>
            <span className="block text-xs text-text-secondary">New</span>
          </span>
          <ChevronRight className="h-4 w-4 text-text-muted transition-transform group-hover:translate-x-0.5" />
        </button>
      </div>

      {pendingSyncCount > 0 ? (
        <div className="rounded-xl border border-border-subtle bg-surface-card/70">
          <button
            type="button"
            onClick={onToggleSyncDetails}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] text-text-secondary"
            aria-expanded={syncDetailsVisible}
          >
            <CloudUpload className="h-3.5 w-3.5 text-text-muted" />
            <span className="min-w-0 flex-1">
              {pendingSyncCount} {pendingSyncCount === 1 ? "Clip" : "Clips"}{" "}
              waiting to sync
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 text-text-muted transition-transform ${
                syncDetailsVisible ? "rotate-180" : ""
              }`}
            />
          </button>
          {syncDetailsVisible ? (
            <div className="border-t border-border-subtle px-3 py-2 text-[11px] leading-5 text-text-muted">
              Keep the downloaded audio on the device that created these Clips.
              They enter New after audio sync finishes.
            </div>
          ) : null}
        </div>
      ) : null}
      {uploadFailedCount > 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-status-warning-fg/25 bg-status-warning-fg/5 px-3 py-2 text-[11px] text-text-secondary">
          <AlertTriangle className="h-3.5 w-3.5 text-status-warning-fg" />
          <span className="min-w-0 flex-1">
            {uploadFailedCount}{" "}
            {uploadFailedCount === 1
              ? "Clip needs sync from its source device"
              : "Clips need sync from their source device"}
          </span>
          <button
            type="button"
            aria-label="Retry Clip sync"
            title="Retry Clip sync"
            onClick={onRetrySync}
            disabled={!onRetrySync}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raised disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
    </section>
  );
}

function Waveform({ playing }: { playing: boolean }) {
  return (
    <div
      className="flex h-16 items-center justify-center gap-1"
      aria-hidden="true"
      data-playing={playing ? "true" : "false"}
    >
      {WAVEFORM_HEIGHTS.map((height, index) => (
        <span
          key={`${height}-${index}`}
          className={`w-1 rounded-full transition-all duration-300 ${
            playing
              ? "bg-action-primary-bg opacity-90"
              : "bg-text-muted opacity-45"
          }`}
          style={{ height: `${height}%` }}
        />
      ))}
    </div>
  );
}

function ReviewAssistButton({
  label,
  active = false,
  children,
  onClick,
}: {
  label: string;
  active?: boolean;
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active || undefined}
      onClick={onClick}
      className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 ${
        active
          ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
          : "border-border bg-surface-card text-text-secondary hover:bg-surface-raised hover:text-text-primary"
      }`}
    >
      {children}
    </button>
  );
}

export function PodcastClipReviewCard({
  title,
  sourceTitle,
  durationLabel,
  playing,
  playbackRate,
  transcriptVisible,
  contextVisible,
  transcript,
  previousContext,
  nextContext,
  onTogglePlay,
  onReplay,
  onToggleSpeed,
  onToggleTranscript,
  onToggleContext,
  onUnderstood,
  onStillUnclear,
}: {
  title: string;
  sourceTitle: string;
  durationLabel: string;
  playing: boolean;
  playbackRate: 0.8 | 1;
  transcriptVisible: boolean;
  contextVisible: boolean;
  transcript: string;
  previousContext?: string;
  nextContext?: string;
  onTogglePlay: () => void;
  onReplay: () => void;
  onToggleSpeed: () => void;
  onToggleTranscript: () => void;
  onToggleContext: () => void;
  onUnderstood: () => void;
  onStillUnclear: () => void;
}) {
  return (
    <section className="mx-auto w-full max-w-2xl rounded-[2rem] border border-border bg-surface-card p-5 shadow-card sm:p-7">
      <div className="flex items-start gap-3">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-action-primary-bg">
          <Headphones className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold text-text-primary sm:text-lg">
            {title}
          </h2>
          <p className="mt-0.5 truncate text-xs text-text-muted">
            {sourceTitle} · {durationLabel}
          </p>
        </div>
      </div>

      <div className="mt-6 rounded-2xl border border-border-subtle bg-surface-canvas/65 px-4 py-5 text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-text-muted">
          {transcriptVisible ? "Transcript" : "Listen first"}
        </p>
        <Waveform playing={playing} />
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={playing ? "Pause clip" : "Play clip"}
          className="mx-auto mt-1 inline-flex h-14 w-14 items-center justify-center rounded-full bg-text-primary text-text-inverse shadow-soft transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas"
        >
          {playing ? (
            <span className="flex gap-1" aria-hidden="true">
              <span className="h-5 w-1.5 rounded-sm bg-current" />
              <span className="h-5 w-1.5 rounded-sm bg-current" />
            </span>
          ) : (
            <Play className="ml-0.5 h-5 w-5 fill-current" />
          )}
        </button>
      </div>

      <div className="mt-3 flex items-center justify-center gap-2">
        <ReviewAssistButton label="Replay clip" onClick={onReplay}>
          <RotateCcw className="h-4 w-4" />
        </ReviewAssistButton>
        <ReviewAssistButton
          label={
            playbackRate === 1 ? "Play at 0.8 speed" : "Play at normal speed"
          }
          active={playbackRate === 0.8}
          onClick={onToggleSpeed}
        >
          {playbackRate === 1 ? "1×" : "0.8×"}
        </ReviewAssistButton>
        <ReviewAssistButton
          label={transcriptVisible ? "Hide transcript" : "Reveal transcript"}
          active={transcriptVisible}
          onClick={onToggleTranscript}
        >
          {transcriptVisible ? (
            <EyeOff className="h-4 w-4" />
          ) : (
            <Eye className="h-4 w-4" />
          )}
        </ReviewAssistButton>
        <ReviewAssistButton
          label={contextVisible ? "Hide context" : "Show context"}
          active={contextVisible}
          onClick={onToggleContext}
        >
          <ListMusic className="h-4 w-4" />
        </ReviewAssistButton>
      </div>

      {transcriptVisible || contextVisible ? (
        <div className="mt-5 space-y-3 rounded-2xl border border-border-subtle bg-surface-canvas/55 p-4 text-center">
          {contextVisible && previousContext ? (
            <p className="text-xs leading-5 text-text-muted opacity-70">
              {previousContext}
            </p>
          ) : null}
          {transcriptVisible ? (
            <p className="text-lg font-medium leading-8 text-text-primary sm:text-xl">
              {transcript}
            </p>
          ) : (
            <p className="text-sm text-text-muted">
              Transcript is still hidden.
            </p>
          )}
          {contextVisible && nextContext ? (
            <p className="text-xs leading-5 text-text-muted opacity-70">
              {nextContext}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="mt-6 grid grid-cols-2 gap-3">
        <Button type="button" variant="outline" onClick={onStillUnclear}>
          Still unclear
        </Button>
        <Button type="button" onClick={onUnderstood}>
          Understood
        </Button>
      </div>
    </section>
  );
}
