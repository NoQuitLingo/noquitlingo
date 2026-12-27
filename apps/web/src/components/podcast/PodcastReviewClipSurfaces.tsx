import { useEffect, useId, useState } from "react";
import type { PodcastClipPlanResponse } from "@noquitlingo/api";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  getActionFailureFeedback,
  usePodcastClipPlan,
  type UsePodcastClipPlanResult,
} from "@noquitlingo/shared";
import {
  Check,
  CloudUpload,
  ChevronDown,
  AlertTriangle,
  Info,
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

export { PodcastClipReviewCard } from "./PodcastClipReviewCard";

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
      className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border-border bg-transparent text-text-secondary transition-colors hover:text-action-primary-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/45 aria-pressed:text-action-primary-bg lg:border"
    >
      <span className="relative inline-flex h-3.5 w-3.5" aria-hidden="true">
        <Scissors className="absolute inset-0 h-full w-full" />
        <Scissors className="animate-ai-icon-sheen absolute inset-0 h-full w-full text-text-secondary brightness-200" />
      </span>
      {candidateCount > 0 ? (
        <span className="pointer-events-none absolute -end-1 -top-2 min-w-4 rounded-full bg-action-primary-bg px-1 text-center text-[9px] font-semibold leading-4 text-text-inverse">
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
  const coverageLabel = t(
    `podcast:clip.coverageLevels.${snapshot.coverageKey}`,
  );

  return (
    <section
      aria-labelledby={`${rangeId}-title`}
      className="rounded-2xl border border-border bg-surface-canvas/70 p-3 shadow-sm"
    >
      <div className="flex items-center gap-2.5">
        <h3
          id={`${rangeId}-title`}
          className="min-w-0 flex-1 text-sm font-semibold text-text-primary"
        >
          {t("podcast:clip.createTitle")}
        </h3>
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
        <p className="mt-2 text-xs leading-5 text-text-secondary">
          {t("podcast:clip.selectionExplanation")}
        </p>
      ) : null}

      <label htmlFor={rangeId} className="sr-only">
        {t("podcast:clip.coverage")}
      </label>
      <div className="relative mt-2">
        {/* A column-wide thumb aligns native tap and drag targets with the four labels. */}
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
          className="peer absolute inset-0 m-0 h-full w-full cursor-pointer appearance-none opacity-0 disabled:cursor-default [&::-moz-range-thumb]:w-1/4 [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:w-1/4 [&::-webkit-slider-thumb]:appearance-none"
          aria-valuetext={t("podcast:clip.coverageValue", {
            label: coverageLabel,
            count: formatter.formatNumber(snapshot.clipCount),
          })}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none relative grid grid-cols-4 rounded-md text-center text-[11px] leading-4 text-text-secondary peer-focus-visible:ring-2 peer-focus-visible:ring-action-primary-bg/45 peer-disabled:opacity-50"
        >
          <div className="absolute inset-x-[12.5%] top-0 flex h-7 items-center">
            <div className="h-0.5 w-full rounded-full bg-border-strong">
              <div
                className="h-full rounded-full bg-action-primary-bg"
                style={{ width: `${(coverage / 3) * 100}%` }}
              />
            </div>
          </div>
          {PODCAST_CLIP_COVERAGE_STEPS.map((step, index) => (
            <span
              key={step.key}
              className={`relative min-w-0 hyphens-auto [overflow-wrap:anywhere] ${
                index === coverage ? "font-semibold text-text-primary" : ""
              }`}
            >
              <span className="flex h-7 items-center justify-center">
                <span
                  className={`rounded-full ${
                    index === coverage
                      ? "h-3 w-3 bg-action-primary-bg ring-4 ring-action-primary-bg/15"
                      : index < coverage
                        ? "h-1.5 w-1.5 bg-action-primary-bg"
                        : "h-1.5 w-1.5 bg-border-strong"
                  }`}
                />
              </span>
              {t(`podcast:clip.coverageLevels.${step.key}`)}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 tabular-nums">
        <span className="text-sm font-semibold text-text-primary">
          {t("podcast:clip.selectedOfTotal", {
            selected: formatter.formatNumber(snapshot.clipCount),
            total: formatter.formatNumber(totalCandidates),
          })}
        </span>
        <span className="text-xs font-medium text-text-primary">
          {t("podcast:clip.estimatedMinutes", {
            time: formatter.formatDuration(snapshot.estimatedMinutes * 60, {
              maxUnits: 1,
              unitDisplay: "short",
            }),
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
