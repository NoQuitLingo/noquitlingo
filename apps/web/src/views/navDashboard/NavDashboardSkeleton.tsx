const skeletonBaseClass =
  "animate-pulse rounded-full bg-gradient-to-r from-surface-raised via-surface-card to-surface-raised shadow-[inset_0_1px_0_rgb(var(--color-surface-raised-rgb)/0.75)]";

const coverToneClasses = [
  "from-action-primary-bg/10 via-surface-card to-action-secondary-bg/10",
  "from-action-secondary-bg/10 via-surface-card to-status-info-fg/10",
  "from-status-success-fg/10 via-surface-card to-action-primary-bg/10",
  "from-status-warning-fg/10 via-surface-card to-action-secondary-bg/10",
] as const;

function SkeletonBlock({
  className,
}: {
  className: string;
}) {
  return <div aria-hidden="true" className={`${skeletonBaseClass} ${className}`} />;
}

function SkeletonSheen() {
  return (
    <div
      data-skeleton-sheen="true"
      data-skeleton-animation="shimmer"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-surface-raised/80 to-transparent opacity-60 animate-skeleton-shimmer"
    />
  );
}

function SectionKicker({ children }: { children: string }) {
  return (
    <p className="mb-1 inline-flex items-center gap-2 rounded-full border border-border-default bg-surface-raised px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
      <span className="h-1.5 w-1.5 rounded-full bg-action-primary-bg/60" />
      {children}
    </p>
  );
}

function ContinueCardSkeleton({ index }: { index: number }) {
  const toneClass = coverToneClasses[index % coverToneClasses.length];

  return (
    <div className="flex min-w-[132px] max-w-[132px] flex-col sm:min-w-[170px] sm:max-w-[170px]">
      <div
        className={`relative aspect-[2/3] overflow-hidden rounded-2xl border border-border bg-gradient-to-br ${toneClass} shadow-card backdrop-blur-xl sm:rounded-[1.7rem]`}
      >
        <SkeletonSheen />
        <div className="absolute -right-7 -top-7 h-24 w-24 rounded-full bg-surface-raised/45" />
        <SkeletonBlock className="absolute left-3 top-3 h-5 w-14 ring-1 ring-border-subtle/60" />
        <div className="absolute inset-x-3 top-12 space-y-2 rounded-xl bg-surface-raised/55 p-3 ring-1 ring-border-subtle/50">
          <SkeletonBlock className="h-3 w-4/5" />
          <SkeletonBlock className="h-2.5 w-3/5" />
        </div>
        <SkeletonBlock className="absolute bottom-4 left-3 h-7 w-10 rounded-xl" />
        <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-surface-raised/60">
          <div className="h-full w-2/5 rounded-r-full bg-action-primary-bg/30" />
        </div>
      </div>
      <div className="mt-3 space-y-2">
        <SkeletonBlock className="h-3.5 w-4/5" />
        <SkeletonBlock className="h-3 w-3/5" />
      </div>
      <SkeletonBlock className="mt-3 h-7 w-20" />
    </div>
  );
}

function SourceCardSkeleton({ index }: { index: number }) {
  const toneClass = coverToneClasses[index % coverToneClasses.length];

  return (
    <div className="text-left">
      <div
        className={`relative aspect-[2/3] overflow-hidden rounded-2xl border border-border bg-gradient-to-br ${toneClass} shadow-card backdrop-blur-xl sm:rounded-[1.7rem]`}
      >
        <SkeletonSheen />
        <div className="absolute inset-x-[12%] top-[12%] space-y-2 rounded-xl bg-surface-raised/45 p-3 ring-1 ring-border-subtle/45">
          <SkeletonBlock className="h-3 w-4/5" />
          <SkeletonBlock className="h-2.5 w-3/5" />
        </div>
        <div className="absolute bottom-4 left-3 right-3 space-y-2">
          <SkeletonBlock className="h-3.5 w-3/4" />
          <SkeletonBlock className="h-3 w-1/2" />
        </div>
      </div>
      <div className="mt-3 min-h-[60px] space-y-2 [@media(max-width:360px)]:min-h-[72px] sm:min-h-[44px]">
        <SkeletonBlock className="h-3.5 w-5/6" />
        <SkeletonBlock className="h-3 w-2/3" />
      </div>
    </div>
  );
}

export function NavDashboardLoadingSkeleton() {
  return (
    <main
      role="status"
      aria-live="polite"
      aria-label="Loading home dashboard"
      className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-12 pt-8 lg:px-10"
    >
      <span className="sr-only">Loading home dashboard</span>
      <section data-skeleton-section="continue" className="mb-7 sm:mb-10">
        <div className="mb-4 sm:mb-5">
          <SectionKicker>Continue Learning</SectionKicker>
          <SkeletonBlock className="h-8 w-72 max-w-full sm:h-10 sm:w-96" />
        </div>
        <div className="-mx-1 flex items-stretch gap-3 overflow-hidden px-1 pb-2 sm:gap-4">
          {[0, 1, 2, 3].map((item) => (
            <ContinueCardSkeleton key={item} index={item} />
          ))}
        </div>
      </section>

      <section data-skeleton-section="collections">
        <div className="mb-4 flex items-center justify-between gap-4 sm:mb-5">
          <div>
            <h2 className="text-lg font-bold tracking-tight text-text-primary sm:text-xl">
              Explore Collections
            </h2>
            <SkeletonBlock className="mt-2 h-3 w-56 max-w-full" />
          </div>
          <SkeletonBlock className="h-7 w-28" />
        </div>
        <NavCollectionsLoadingSkeleton />
      </section>
    </main>
  );
}

export function NavCollectionsLoadingSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading source collections"
      className="space-y-6 sm:space-y-7"
    >
      <span className="sr-only">Loading source collections</span>
      {[0, 1, 2, 3].map((item) => (
        <div key={item} className="overflow-hidden">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <SkeletonBlock className="h-5 w-40" />
              <SkeletonBlock className="mt-2 h-3 w-24" />
            </div>
            <SkeletonBlock className="h-4 w-4 rounded-full" />
          </div>
          <div className="flex gap-3 overflow-hidden sm:gap-4">
            {[0, 1, 2, 3, 4].map((cover) => (
              <div key={cover} className="w-[104px] shrink-0 sm:w-[128px]">
                <SourceCardSkeleton index={cover + item} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function NavSourceCardsLoadingSkeleton({
  label = "Loading sources",
}: {
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5"
    >
      <span className="sr-only">{label}</span>
      {[0, 1, 2, 3, 4].map((item) => (
        <SourceCardSkeleton key={item} index={item} />
      ))}
    </div>
  );
}
