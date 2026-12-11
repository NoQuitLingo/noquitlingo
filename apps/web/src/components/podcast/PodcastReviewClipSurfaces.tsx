import { useEffect, useId, useState, type ReactNode } from "react";
import type { PodcastClipPlanResponse } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getActionFailureFeedback,
  usePodcastClipPlan,
  type UsePodcastClipPlanResult,
} from "@lumoralingo/shared";
import {
  Check,
  CloudUpload,
  ChevronDown,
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
} from "lucide-react";

import { Button } from "../ui";
import { ForwardChevronIcon } from "../ui/DirectionalIcons";
import type { PodcastClipUploadProgress } from "../../utils/podcastClipUploadQueue";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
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
  const { t } = useI18n();
  const label = t(
    clipped ? "podcast:clip.removeMoment" : "podcast:clip.addMoment",
  );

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
            : "border-border bg-surface-card text-text-muted hover:border-border-hover hover:bg-surface-raisedHover hover:text-text-primary"
        }`}
      >
        <Scissors className="h-[18px] w-[18px]" />
      </button>

      {showCoachmark ? (
        <div className="absolute end-0 top-[calc(100%+0.5rem)] z-20 w-max max-w-52 rounded-xl border border-border bg-surface-inverse px-3 py-2 text-xs leading-5 text-text-inverse shadow-xl">
          {t("podcast:clip.coachmark")}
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
  const { t } = useI18n();
  return (
    <button
      type="button"
      aria-label={t("podcast:clip.openPlan")}
      aria-pressed={active}
      title={t("podcast:clip.plan")}
      onClick={onClick}
      className={`relative inline-flex h-7 w-7 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 ${
        active
          ? "border-action-primary-bg/35 bg-action-primary-bg/10 text-action-primary-bg"
          : "border-border text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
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

function materializationStatusText(
  progress: PodcastClipUploadProgress,
  localization: Pick<ReturnType<typeof useI18n>, "formatter" | "t">,
): string {
  const { formatter, t } = localization;
  const completed = Math.min(
    progress.total,
    progress.uploaded + progress.failed,
  );
  const current = Math.min(progress.total, completed + 1);
  const count = (value: number) => ({
    count: value,
    formattedCount: formatter.formatNumber(value),
  });
  if (progress.phase === "paused") {
    const summary = formatter.formatList(
      [
        progress.uploaded > 0
          ? t("podcast:clip.materialization.ready", count(progress.uploaded))
          : null,
        progress.failed > 0
          ? t("podcast:clip.materialization.failed", count(progress.failed))
          : null,
        progress.pending > 0
          ? t("podcast:clip.materialization.waiting", count(progress.pending))
          : null,
      ].filter((value): value is string => Boolean(value)),
      { style: "short", type: "unit" },
    );
    const reason = t(
      progress.pauseReason === "offline" || progress.pauseReason === "network"
        ? "podcast:clip.materialization.reconnect"
        : progress.pauseReason === "authentication"
          ? "podcast:clip.materialization.signIn"
          : progress.pauseReason === "rate_limited" ||
              progress.pauseReason === "server"
            ? "podcast:clip.materialization.serverUnavailable"
            : progress.pauseReason === "scope_changed"
              ? "podcast:clip.materialization.returnToScope"
              : progress.pauseReason === "encoder_init_failed"
                ? "podcast:clip.materialization.processorFailed"
                : progress.pauseReason === "source_unreadable"
                  ? "podcast:clip.materialization.sourceUnreadable"
                  : "podcast:clip.materialization.storageUnavailable",
    );
    return summary
      ? t("podcast:clip.materialization.pausedWithSummary", {
          summary,
          reason,
        })
      : reason;
  }
  if (progress.phase === "complete") {
    return progress.failed > 0
      ? t("podcast:clip.materialization.completeWithFailures", {
          ready: t(
            "podcast:clip.materialization.ready",
            count(progress.uploaded),
          ),
          failed: t(
            "podcast:clip.materialization.failed",
            count(progress.failed),
          ),
        })
      : t(
          "podcast:clip.materialization.completeReady",
          count(progress.uploaded),
        );
  }
  if (progress.phase === "recovering") {
    return progress.pending > 0
      ? t("podcast:clip.materialization.resuming", count(progress.pending))
      : t("podcast:clip.materialization.checking");
  }
  const position = {
    current: formatter.formatNumber(current),
    total: formatter.formatNumber(progress.total),
  };
  if (progress.phase === "encoding") {
    return t("podcast:clip.materialization.preparing", position);
  }
  if (progress.phase === "hashing" || progress.phase === "persisting") {
    return t("podcast:clip.materialization.securing", position);
  }
  return t("podcast:clip.materialization.uploading", position);
}

export function PodcastClipMaterializationStatus({
  progress,
}: {
  progress?: PodcastClipUploadProgress | null;
}) {
  const { formatter, t } = useI18n();
  if (!progress || (progress.phase === "complete" && progress.total === 0)) {
    return null;
  }
  const warning = progress.phase === "paused" || progress.failed > 0;
  const complete = progress.phase === "complete";
  const processed = Math.min(
    progress.total,
    Math.max(progress.uploaded + progress.failed, progress.encoded),
  );
  const percent =
    progress.total > 0 ? Math.round((processed / progress.total) * 100) : 0;
  const Icon = warning ? AlertTriangle : complete ? Check : Loader2;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`mt-2 rounded-xl border px-3 py-2.5 text-[11px] leading-5 ${
        warning
          ? "border-status-warning-fg/25 bg-status-warning-fg/5 text-text-secondary"
          : "border-border-subtle bg-surface-card/75 text-text-secondary"
      }`}
    >
      <div className="flex items-start gap-2">
        <Icon
          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
            !warning && !complete ? "animate-spin" : ""
          } ${warning ? "text-status-warning-fg" : "text-action-primary-bg"}`}
        />
        <span className="min-w-0 flex-1">
          {materializationStatusText(progress, { formatter, t })}
        </span>
      </div>
      {progress.total > 0 && !complete ? (
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-border-subtle"
          aria-hidden="true"
        >
          <div
            className="h-full rounded-full bg-action-primary-bg transition-[width] duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

export function PodcastClipPlan({
  totalCandidates,
  manualClipCount,
  coverage,
  onCoverageChange,
  saveState = "idle",
  onSave,
  snapshot: planSnapshot,
}: {
  totalCandidates: number;
  manualClipCount: number;
  coverage: PodcastClipCoverage;
  onCoverageChange: (coverage: PodcastClipCoverage) => void;
  saveState?: PodcastClipPlanSaveState;
  onSave: (snapshot: PodcastClipPlanSnapshot) => void;
  snapshot?: PodcastClipPlanSnapshot;
}) {
  const rangeId = useId();
  const { formatter, t } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const snapshot =
    planSnapshot ??
    getPodcastClipPlanSnapshot({
      totalCandidates,
      manualClipCount,
      coverage,
    });
  const automaticSelectionCount = Math.max(
    0,
    snapshot.clipCount - snapshot.manualClipCount,
  );
  const coverageLabel = t(
    `podcast:clip.coverageLevels.${snapshot.coverageKey}`,
  );

  return (
    <section
      aria-labelledby={`${rangeId}-title`}
      className="rounded-2xl border border-border bg-surface-canvas/70 p-3 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-action-primary-bg/10 text-action-primary-bg">
          <ListMusic className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h3
            id={`${rangeId}-title`}
            className="text-sm font-semibold text-text-primary"
          >
            {t("podcast:clip.createTitle")}
          </h3>
          <p className="mt-0.5 text-[11px] leading-4 text-text-secondary">
            {t("podcast:clip.usefulMoments", {
              count: totalCandidates,
              formattedCount: formatter.formatNumber(totalCandidates),
            })}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("podcast:clip.whySelected")}
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((open) => !open)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45"
        >
          <Info className="h-4 w-4" />
        </button>
      </div>

      {detailsOpen ? (
        <div className="mt-3 rounded-xl border border-border-subtle bg-surface-card px-3 py-2 text-[11px] leading-5 text-text-secondary">
          {t("podcast:clip.selectionExplanation")}
        </div>
      ) : null}

      <div className="mt-4">
        <label
          htmlFor={rangeId}
          className="block text-[11px] font-semibold uppercase tracking-[0.16em] text-text-secondary"
        >
          {t("podcast:clip.coverage")}
        </label>
        <input
          id={rangeId}
          type="range"
          min={0}
          max={3}
          step={1}
          value={coverage}
          disabled={saveState === "saving"}
          onChange={(event) =>
            onCoverageChange(
              Number(event.currentTarget.value) as PodcastClipCoverage,
            )
          }
          className="mt-3 h-2 w-full cursor-pointer accent-action-primary-bg disabled:cursor-default disabled:opacity-55"
          aria-valuetext={t("podcast:clip.coverageValue", {
            label: coverageLabel,
            count: formatter.formatNumber(snapshot.clipCount),
          })}
        />
        <div
          aria-hidden="true"
          className="mt-1 grid grid-cols-4 text-center text-[9px] text-text-secondary"
        >
          {PODCAST_CLIP_COVERAGE_STEPS.map((step) => (
            <span
              key={step.key}
              className={
                step.key === snapshot.coverageKey
                  ? "font-semibold text-text-primary"
                  : undefined
              }
            >
              {t(`podcast:clip.coverageLevels.${step.key}`)}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-border-subtle bg-surface-card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-[0.14em] text-text-secondary">
            {t("podcast:clip.save")}
          </div>
          <div className="mt-1 text-lg font-semibold text-text-primary">
            {t("podcast:clip.clipCount", {
              count: snapshot.clipCount,
              formattedCount: formatter.formatNumber(snapshot.clipCount),
            })}
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-surface-card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-[0.14em] text-text-secondary">
            {t("podcast:clip.firstPass")}
          </div>
          <div className="mt-1 text-lg font-semibold text-text-primary">
            {t("podcast:clip.estimatedMinutes", {
              time: formatter.formatDuration(snapshot.estimatedMinutes * 60, {
                maxUnits: 1,
                unitDisplay: "short",
              }),
            })}
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2 text-[11px] leading-4 text-text-secondary">
        <Scissors className="h-3.5 w-3.5 shrink-0 text-action-primary-bg" />
        <span>
          {t("podcast:clip.selectionSummary", {
            manual: formatter.formatNumber(snapshot.manualClipCount),
            automatic: formatter.formatNumber(automaticSelectionCount),
          })}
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
          ? t("podcast:clip.saved", {
              count: snapshot.clipCount,
              formattedCount: formatter.formatNumber(snapshot.clipCount),
            })
          : t("podcast:clip.saveCount", {
              count: snapshot.clipCount,
              formattedCount: formatter.formatNumber(snapshot.clipCount),
            })}
      </Button>
      <p className="mt-2 text-center text-[10px] leading-4 text-text-secondary">
        {t("podcast:clip.scheduleHint")}
      </p>
    </section>
  );
}

export function PodcastClipPlanController({
  episodeId,
  onSaved,
}: {
  episodeId: string | number;
  onSaved?: (plan: PodcastClipPlanResponse) => void;
}) {
  const controller = usePodcastClipPlan({ episodeId, onSaved });
  return <PodcastClipPlanControllerView controller={controller} />;
}

export function PodcastClipPlanControllerView({
  controller,
  materializationProgress,
}: {
  controller: UsePodcastClipPlanResult;
  materializationProgress?: PodcastClipUploadProgress | null;
}) {
  const { formatMessage, t } = useI18n();
  const { data, actions } = controller;
  const errorMessage = data.error
    ? getActionFailureFeedback(data.error, {
        titleDescriptor: describeMessage("podcast:clip.planUnavailableTitle"),
        messageDescriptor: describeMessage(
          "podcast:clip.planUnavailableMessage",
        ),
      }).messageDescriptor
    : null;

  useEffect(() => {
    if (!data.error) return;
    reportWebActionFailure(data.error, {
      operation: "podcast.clip_plan.prepare",
    });
  }, [data.error]);

  if (errorMessage && !data.plan) {
    return (
      <>
        <div
          role="alert"
          className="rounded-xl border border-status-error-fg/25 bg-status-error-fg/5 px-3 py-2 text-[11px] leading-5 text-status-error-fg"
        >
          <p>{formatMessage(errorMessage)}</p>
          <button
            type="button"
            onClick={() => void actions.load()}
            className="mt-2 font-semibold underline underline-offset-2"
          >
            {t("podcast:actions.tryAgain")}
          </button>
        </div>
        <PodcastClipMaterializationStatus progress={materializationProgress} />
      </>
    );
  }

  if (data.loading || !data.plan) {
    return (
      <>
        <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface-card px-3 py-2 text-[11px] text-text-secondary">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t("podcast:clip.findingMoments")}
        </div>
        <PodcastClipMaterializationStatus progress={materializationProgress} />
      </>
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
        snapshot={data.snapshot ?? undefined}
      />
      <PodcastClipMaterializationStatus progress={materializationProgress} />
      {errorMessage ? (
        <p className="mt-2 text-[11px] leading-5 text-status-error-fg">
          {formatMessage(errorMessage)}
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
  retryingSync = false,
  syncProgress,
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
  retryingSync?: boolean;
  syncProgress?: PodcastClipUploadProgress | null;
  onStartDue?: () => void;
  onStartNew?: () => void;
  onToggleSyncDetails?: () => void;
  onRetrySync?: () => void;
}) {
  const { formatter, t } = useI18n();
  return (
    <section
      aria-label={t("podcast:clip.availability")}
      className="mt-5 space-y-2"
    >
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onStartDue}
          disabled={dueCount === 0}
          className="group flex min-h-20 items-center gap-3 rounded-2xl border border-border bg-surface-card px-3 py-3 text-start shadow-sm transition-colors hover:border-border-hover hover:bg-surface-raisedHover disabled:cursor-default disabled:opacity-55"
        >
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-status-warning-fg/10 text-status-warning-fg">
            <RotateCcw className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <strong className="block text-xl font-semibold text-text-primary">
              {formatter.formatNumber(dueCount)}
            </strong>
            <span className="block text-xs text-text-secondary">
              {t("podcast:clip.due")}
            </span>
          </span>
          <ForwardChevronIcon className="h-4 w-4 text-text-muted transition-transform ltr:group-hover:translate-x-0.5 rtl:group-hover:-translate-x-0.5" />
        </button>

        <button
          type="button"
          onClick={onStartNew}
          disabled={readyCount === 0}
          className="group flex min-h-20 items-center gap-3 rounded-2xl border border-border bg-surface-card px-3 py-3 text-start shadow-sm transition-colors hover:border-action-primary-bg/35 hover:bg-action-primary-bg/5 disabled:cursor-default disabled:opacity-55"
        >
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-action-primary-bg/10 text-action-primary-bg">
            <Play className="h-4 w-4 fill-current" />
          </span>
          <span className="min-w-0 flex-1">
            <strong className="block text-xl font-semibold text-text-primary">
              {formatter.formatNumber(readyCount)}
            </strong>
            <span className="block text-xs text-text-secondary">
              {t("podcast:clip.new")}
            </span>
          </span>
          <ForwardChevronIcon className="h-4 w-4 text-text-muted transition-transform ltr:group-hover:translate-x-0.5 rtl:group-hover:-translate-x-0.5" />
        </button>
      </div>

      {pendingSyncCount > 0 ? (
        <div className="rounded-xl border border-border-subtle bg-surface-card/70">
          <div className="flex items-center">
            <button
              type="button"
              onClick={onToggleSyncDetails}
              className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-start text-[11px] text-text-secondary"
              aria-expanded={syncDetailsVisible}
            >
              <CloudUpload className="h-3.5 w-3.5 text-text-muted" />
              <span className="min-w-0 flex-1">
                {t("podcast:clip.waitingToSync", {
                  count: pendingSyncCount,
                  formattedCount: formatter.formatNumber(pendingSyncCount),
                })}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-text-muted transition-transform ${
                  syncDetailsVisible ? "rotate-180" : ""
                }`}
              />
            </button>
            {onRetrySync ? (
              <button
                type="button"
                aria-label={t("podcast:clip.retryUploads")}
                title={t("podcast:clip.retryUploads")}
                onClick={onRetrySync}
                disabled={retryingSync}
                className="me-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover disabled:opacity-50"
              >
                {retryingSync ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
              </button>
            ) : null}
          </div>
          {syncDetailsVisible ? (
            <div className="border-t border-border-subtle px-3 py-2 text-[11px] leading-5 text-text-muted">
              {t("podcast:clip.syncHint")}
            </div>
          ) : null}
        </div>
      ) : null}
      {uploadFailedCount > 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-status-warning-fg/25 bg-status-warning-fg/5 px-3 py-2 text-[11px] text-text-secondary">
          <AlertTriangle className="h-3.5 w-3.5 text-status-warning-fg" />
          <span className="min-w-0 flex-1">
            {t("podcast:clip.needsSourceSync", {
              count: uploadFailedCount,
              formattedCount: formatter.formatNumber(uploadFailedCount),
            })}
          </span>
          {onRetrySync && pendingSyncCount === 0 ? (
            <button
              type="button"
              aria-label={t("podcast:clip.retrySync")}
              title={t("podcast:clip.retrySync")}
              onClick={onRetrySync}
              disabled={retryingSync}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover disabled:opacity-50"
            >
              {retryingSync ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
            </button>
          ) : null}
        </div>
      ) : null}
      <PodcastClipMaterializationStatus progress={syncProgress} />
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
          : "border-border bg-surface-card text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary"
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
  submitting = false,
  canAnswer = true,
  playbackRate,
  transcriptVisible,
  contextVisible,
  transcript,
  previousContext,
  nextContext,
  seekControls,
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
  submitting?: boolean;
  canAnswer?: boolean;
  playbackRate: 0.8 | 1;
  transcriptVisible: boolean;
  contextVisible: boolean;
  transcript: ReactNode;
  previousContext?: string;
  nextContext?: string;
  seekControls?: ReactNode;
  onTogglePlay: () => void;
  onReplay: () => void;
  onToggleSpeed: () => void;
  onToggleTranscript: () => void;
  onToggleContext: () => void;
  onUnderstood: () => void;
  onStillUnclear: () => void;
}) {
  const { t } = useI18n();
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
          {t(
            transcriptVisible
              ? "podcast:clip.transcript"
              : "podcast:clip.listenFirst",
          )}
        </p>
        {seekControls ?? <Waveform playing={playing} />}
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={t(playing ? "podcast:clip.pause" : "podcast:clip.play")}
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
        <ReviewAssistButton label={t("podcast:clip.replay")} onClick={onReplay}>
          <RotateCcw className="h-4 w-4" />
        </ReviewAssistButton>
        <ReviewAssistButton
          label={t(
            playbackRate === 1
              ? "podcast:clip.slowSpeed"
              : "podcast:clip.normalSpeed",
          )}
          active={playbackRate === 0.8}
          onClick={onToggleSpeed}
        >
          {playbackRate === 1 ? "1×" : "0.8×"}
        </ReviewAssistButton>
        <ReviewAssistButton
          label={t(
            transcriptVisible
              ? "podcast:clip.hideTranscript"
              : "podcast:clip.revealTranscript",
          )}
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
          label={t(
            contextVisible
              ? "podcast:clip.hideContext"
              : "podcast:clip.showContext",
          )}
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
              {t("podcast:clip.transcriptHidden")}
            </p>
          )}
          {contextVisible && nextContext ? (
            <p className="text-xs leading-5 text-text-muted opacity-70">
              {nextContext}
            </p>
          ) : null}
        </div>
      ) : null}

      {canAnswer ? (
        <div className="mt-6 grid grid-cols-2 gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onStillUnclear}
          >
            {t("podcast:clip.stillUnclear")}
          </Button>
          <Button type="button" disabled={submitting} onClick={onUnderstood}>
            {t("podcast:clip.understood")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
