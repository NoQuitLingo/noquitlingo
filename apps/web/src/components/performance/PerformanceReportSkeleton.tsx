import { useI18n } from "@noquitlingo/i18n/react";

import Card from "./cards/Card";

const skeletonClass = "bg-border-subtle/60";

function SkeletonBlock({ className }: { className: string }) {
  return <div className={`${skeletonClass} ${className}`} />;
}

function KpiSkeleton() {
  return (
    <div
      data-testid="stats-kpi-skeleton"
      className="relative flex min-w-0 items-center gap-2 overflow-hidden rounded-xl border border-border bg-surface-card/95 p-3 backdrop-blur-xl sm:gap-3 sm:rounded-2xl sm:p-5 md:gap-4 md:p-6"
    >
      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-surface-raised sm:h-9 sm:w-9 sm:rounded-xl md:h-11 md:w-11">
        <div className="h-2.5 w-2.5 rounded-full bg-border-default sm:h-3 sm:w-3" />
      </div>
      <div className="min-w-0 flex-1">
        <SkeletonBlock className="mb-1.5 h-3 w-1/2 rounded-md sm:mb-2.5 sm:h-6 md:h-9" />
        <SkeletonBlock className="h-2 w-2/3 rounded-full sm:h-2.5 md:h-3" />
      </div>
    </div>
  );
}

export function LearningTrendsSkeleton() {
  const barHeights = [32, 48, 38, 62, 45, 72, 56, 82, 68, 52, 76, 60];

  return (
    <div className="pt-2">
      <div className="relative pl-10">
        <SkeletonBlock className="absolute left-0 top-0 h-2.5 w-6 rounded-full" />
        <SkeletonBlock className="absolute bottom-0 left-0 h-2.5 w-5 rounded-full" />
        <div className="relative flex h-40 items-end gap-1 overflow-hidden border-b border-l border-border px-2">
          <div className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-border/40" />
          <div className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-border/40" />
          {barHeights.map((height, index) => (
            <div
              key={index}
              className="min-w-2 flex-1"
              style={{ height: `${height}%` }}
            >
              <div className="h-full w-full rounded-t-sm bg-border-subtle/50" />
            </div>
          ))}
        </div>
      </div>

      <div className="mt-6 border-t border-border/70 pt-3 md:hidden">
        <div className="mb-3 flex items-center justify-between gap-4">
          <SkeletonBlock className="h-3 w-24 rounded-full" />
          <SkeletonBlock className="h-3 w-20 rounded-full" />
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-2">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((item) => (
            <SkeletonBlock key={item} className="h-2.5 w-full rounded-full" />
          ))}
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-x-5 gap-y-3">
        {[0, 1, 2, 3, 4, 5, 6].map((item) => (
          <div key={item} className="flex items-center gap-2">
            <div className="h-2.5 w-2.5 rounded-sm bg-border-default" />
            <SkeletonBlock className="h-2.5 w-14 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function LearningActivitySkeleton() {
  const cellOpacities = [
    "opacity-35",
    "opacity-50",
    "opacity-65",
    "opacity-40",
  ];

  return (
    <div className="overflow-hidden">
      <div className="mb-3 flex justify-between gap-4">
        <SkeletonBlock className="h-3 w-24 rounded-full" />
        <SkeletonBlock className="h-3 w-16 rounded-full" />
      </div>
      <div className="grid h-28 auto-cols-fr grid-flow-col grid-rows-7 gap-1 overflow-hidden sm:h-32 sm:gap-1.5">
        {Array.from({ length: 140 }, (_, item) => (
          <div
            key={item}
            className={`h-full w-full rounded-sm bg-border-subtle ${cellOpacities[item % cellOpacities.length]}`}
          />
        ))}
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <SkeletonBlock className="h-2.5 w-8 rounded-full" />
        {[0, 1, 2, 3, 4].map((item) => (
          <SkeletonBlock key={item} className="h-2.5 w-2.5 rounded-sm" />
        ))}
        <SkeletonBlock className="h-2.5 w-8 rounded-full" />
      </div>
    </div>
  );
}

export function PodcastRankingSkeleton() {
  return (
    <div className="space-y-3.5">
      <div className="flex h-10 items-center justify-between rounded-xl border border-border-default bg-surface-raised px-4">
        <SkeletonBlock className="h-2.5 w-24 rounded-full" />
        <SkeletonBlock className="h-3 w-16 rounded-full" />
      </div>
      {[0, 1, 2].map((item) => (
        <div
          key={item}
          className="rounded-xl border border-border-default/80 bg-surface-card px-3.5 py-3 sm:rounded-2xl"
        >
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div className="h-6 w-6 shrink-0 rounded-full bg-surface-raised" />
              <div className="h-10 w-10 shrink-0 rounded-lg bg-surface-raised" />
              <SkeletonBlock className="h-3.5 w-2/3 max-w-48 rounded-full" />
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <SkeletonBlock className="h-3 w-12 rounded-full" />
              <SkeletonBlock className="h-2.5 w-8 rounded-full" />
            </div>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-raised">
            <div
              className="h-full rounded-full bg-border-default"
              style={{ width: `${78 - item * 19}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function PerformanceReportSkeleton() {
  const { t } = useI18n();

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={t("learning:performance.loading.dashboard")}
    >
      <span className="sr-only">
        {t("learning:performance.loading.dashboard")}
      </span>
      <div
        aria-hidden="true"
        className="animate-pulse motion-reduce:animate-none"
      >
        <div
          data-testid="stats-kpi-skeleton-grid"
          className="mb-8 grid grid-cols-2 gap-2 sm:mb-10 sm:grid-cols-4 sm:gap-4 md:mb-12 md:gap-6"
        >
          {[0, 1, 2, 3].map((item) => (
            <KpiSkeleton key={item} />
          ))}
        </div>

        <div className="mb-8 sm:mb-10 md:mb-12">
          <Card
            title={t("learning:performance.sections.trends")}
            action={
              <SkeletonBlock className="h-8 w-8 rounded-lg border border-border-default" />
            }
          >
            <LearningTrendsSkeleton />
          </Card>
        </div>

        <div className="mb-8 sm:mb-10 md:mb-12">
          <Card title={t("learning:performance.sections.activity")}>
            <LearningActivitySkeleton />
          </Card>
        </div>

        <div className="mb-8 sm:mb-10 md:mb-12">
          <Card title={t("learning:performance.sections.podcastRanking")}>
            <PodcastRankingSkeleton />
          </Card>
        </div>
      </div>
    </div>
  );
}
