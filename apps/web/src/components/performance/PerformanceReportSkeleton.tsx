import Card from "./cards/Card";

const skeletonClass =
  "animate-pulse bg-gradient-to-r from-surface-raised via-surface-card to-surface-raised motion-reduce:animate-none";

function SkeletonBlock({ className }: { className: string }) {
  return <div className={`${skeletonClass} ${className}`} />;
}

function KpiSkeleton() {
  return (
    <div
      data-testid="stats-kpi-skeleton"
      className="relative flex min-w-0 items-center gap-2 overflow-hidden rounded-xl border border-border bg-surface-card/95 p-3 backdrop-blur-xl sm:gap-3 sm:rounded-2xl sm:p-5 md:gap-4 md:p-6"
    >
      <SkeletonBlock className="h-4 w-4 shrink-0 rounded-full sm:h-6 sm:w-6 md:h-8 md:w-8" />
      <div className="min-w-0 flex-1">
        <SkeletonBlock className="mb-1 h-3 w-2/3 rounded-full sm:mb-2 sm:h-6 md:h-10" />
        <SkeletonBlock className="h-2 w-3/4 rounded-full sm:h-2.5 md:h-3" />
      </div>
    </div>
  );
}

function LearningTrendsSkeleton() {
  const barHeights = [32, 48, 38, 62, 45, 72, 56, 82, 68, 52, 76, 60];

  return (
    <div className="pt-2">
      <div className="relative pl-10">
        <SkeletonBlock className="absolute left-0 top-0 h-2.5 w-6 rounded-full" />
        <SkeletonBlock className="absolute bottom-0 left-0 h-2.5 w-5 rounded-full" />
        <div className="flex h-40 items-end gap-1 overflow-hidden border-b border-l border-border px-2">
          {barHeights.map((height, index) => (
            <div
              key={index}
              className="min-w-2 flex-1"
              style={{ height: `${height}%` }}
            >
              <SkeletonBlock className="h-full w-full rounded-t-sm" />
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
            <SkeletonBlock
              key={item}
              className="h-2.5 w-full rounded-full"
            />
          ))}
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-4">
        {[0, 1, 2, 3, 4, 5, 6].map((item) => (
          <div key={item} className="flex items-center gap-2">
            <SkeletonBlock className="h-3 w-3 rounded-sm" />
            <SkeletonBlock className="h-2.5 w-14 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

function LearningActivitySkeleton() {
  return (
    <div className="overflow-hidden">
      <div className="mb-3 flex justify-between gap-4">
        <SkeletonBlock className="h-3 w-24 rounded-full" />
        <SkeletonBlock className="h-3 w-16 rounded-full" />
      </div>
      <div className="grid h-28 auto-cols-fr grid-flow-col grid-rows-7 gap-1 overflow-hidden sm:h-32 sm:gap-1.5">
        {Array.from({ length: 140 }, (_, item) => (
          <SkeletonBlock
            key={item}
            className="h-full w-full rounded-sm"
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

function PodcastRankingSkeleton() {
  return (
    <div className="space-y-3.5">
      <div className="flex h-10 items-center justify-between rounded-xl border border-border-default bg-surface-raised px-4">
        <SkeletonBlock className="h-2.5 w-24 rounded-full" />
        <SkeletonBlock className="h-3 w-16 rounded-full" />
      </div>
      {[0, 1, 2].map((item) => (
        <div
          key={item}
          className="rounded-2xl border border-border-default bg-surface-card px-3.5 py-3"
        >
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <SkeletonBlock className="h-6 w-6 shrink-0 rounded-full" />
              <SkeletonBlock className="h-10 w-10 shrink-0 rounded-lg" />
              <SkeletonBlock className="h-3.5 w-2/3 max-w-48 rounded-full" />
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <SkeletonBlock className="h-3 w-12 rounded-full" />
              <SkeletonBlock className="h-2.5 w-8 rounded-full" />
            </div>
          </div>
          <SkeletonBlock className="h-1.5 w-full rounded-full" />
        </div>
      ))}
    </div>
  );
}

export default function PerformanceReportSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label="Loading statistics dashboard"
    >
      <span className="sr-only">Loading statistics dashboard</span>
      <div aria-hidden="true">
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
            title="Learning Trends"
            action={
              <SkeletonBlock className="h-8 w-8 rounded-lg border border-border-default" />
            }
          >
            <LearningTrendsSkeleton />
          </Card>
        </div>

        <div className="mb-8 sm:mb-10 md:mb-12">
          <Card title="Learning Activity">
            <LearningActivitySkeleton />
          </Card>
        </div>

        <div className="mb-8 sm:mb-10 md:mb-12">
          <Card title="Podcast Listening Ranking">
            <PodcastRankingSkeleton />
          </Card>
        </div>
      </div>
    </div>
  );
}
