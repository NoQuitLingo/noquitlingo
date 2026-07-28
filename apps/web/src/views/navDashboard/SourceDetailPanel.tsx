import type { ComponentType } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";

import {
  backButtonClass,
  CoverArtwork,
  CoverCard,
  elevatedCardClass,
} from "./coverCard";
import type { LearningMode, SourceCard } from "./types";

export function SourceDetailPanel({
  activeSource,
  collectionTitle,
  epubDetailLoading = false,
  error,
  LoadingSkeleton,
  loading,
  onBack,
  onNavigateMode,
  onRetry,
  sourceModes,
  sourcesLoaded,
}: {
  activeSource: SourceCard | null;
  collectionTitle: string;
  epubDetailLoading?: boolean;
  error: string | null;
  LoadingSkeleton: ComponentType;
  loading: boolean;
  onBack: () => void;
  onNavigateMode: (path: string) => void;
  onRetry: () => void;
  sourceModes: LearningMode[];
  sourcesLoaded: boolean;
}) {
  if (!activeSource) {
    return (
      <main className="relative z-10 mx-auto w-full max-w-5xl px-5 pb-20 pt-8 lg:px-10">
        <button
          type="button"
          onClick={onBack}
          className={`${backButtonClass} mb-6`}
        >
          <ChevronLeft className="h-4 w-4" />
          <span>Back to Sources</span>
        </button>

        {loading && !sourcesLoaded ? (
          <LoadingSkeleton />
        ) : error && !sourcesLoaded ? (
          <div className="max-w-md rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl">
            <p className="text-sm font-semibold text-text-primary">
              Sources unavailable
            </p>
            <p className="mt-1 text-sm text-text-muted">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-xs font-semibold text-text-inverse"
            >
              Retry Sources
            </button>
          </div>
        ) : (
          <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
            <p className="text-base font-bold text-text-primary">
              Source not found
            </p>
            <p className="mt-2 text-sm leading-relaxed text-text-muted">
              This source may have been removed or is not available in the
              current collection.
            </p>
          </div>
        )}
      </main>
    );
  }

  const sourceProblemDetail = activeSource.isProblem
    ? activeSource.problemDetail || activeSource.summary
    : null;
  const modePickerDescription =
    activeSource.sourceType === "epub"
      ? "Choose how you want to continue this book."
      : "Choose how you want to continue this source.";

  return (
    <main className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-20 pt-8 lg:px-10">
      <button
        type="button"
        onClick={onBack}
        className={`${backButtonClass} mb-5 sm:mb-6`}
      >
        <ChevronLeft className="h-4 w-4" />
        <span>Back to Sources</span>
      </button>

      <section
        className="relative overflow-hidden rounded-[1.75rem] border border-border-default bg-surface-card/95 shadow-card backdrop-blur-xl sm:rounded-[2rem]"
        data-testid="source-detail-hero"
      >
        {activeSource.coverImage ? (
          <CoverArtwork
            src={activeSource.coverImage}
            className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-[0.14] blur-3xl"
            loading="eager"
            fetchPriority="high"
          />
        ) : null}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-surface-card/80 via-surface-card/95 to-action-primary-bg/10" />

        <div className="relative grid gap-5 p-5 sm:grid-cols-[144px_minmax(0,1fr)] sm:items-center sm:gap-7 sm:p-7 lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-9 lg:p-9">
          <div className="mx-auto w-[112px] sm:w-full">
            <CoverCard
              item={activeSource}
              imagePriority={activeSource.coverImage ? "high" : undefined}
            />
          </div>

          <div className="min-w-0 text-center sm:text-left">
            <p className="inline-flex items-center rounded-full border border-border-default bg-surface-canvas/75 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted sm:text-xs">
              {collectionTitle}
            </p>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-4xl">
              {activeSource.title}
            </h1>
            <p className="mt-1 text-sm font-medium text-text-secondary sm:text-base">
              {activeSource.subtitle}
            </p>
            <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-text-muted line-clamp-3 sm:mx-0 sm:mt-4 sm:line-clamp-none">
              {activeSource.summary}
            </p>
          </div>
        </div>
      </section>

      {sourceProblemDetail ? (
        <div className="mt-5 rounded-2xl border border-status-warning-fg/40 bg-status-warning-fg/10 p-4 shadow-soft backdrop-blur-xl">
          <p className="text-sm font-bold text-text-primary">
            Source unavailable
          </p>
          <p className="mt-1 text-sm leading-relaxed text-text-secondary">
            {sourceProblemDetail}
          </p>
        </div>
      ) : (
        <section className="mt-6" data-testid="source-mode-picker">
          <div className="mb-3 flex items-end justify-between gap-4 sm:mb-4">
            <div>
              <h2 className="text-lg font-bold text-text-primary sm:text-xl">
                Study Modes
              </h2>
              <p className="mt-1 text-xs text-text-muted sm:text-sm">
                {modePickerDescription}
              </p>
            </div>
            <span className="shrink-0 text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted sm:text-xs">
              {sourceModes.length} {sourceModes.length === 1 ? "mode" : "modes"}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {sourceModes.map((mode) => {
              const ModeIcon = mode.icon;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => onNavigateMode(mode.path)}
                  className="group flex min-h-24 items-center gap-4 rounded-2xl border border-border-default bg-surface-card/90 p-4 text-left shadow-soft transition duration-200 hover:-translate-y-0.5 hover:border-action-primary-bg/40 hover:bg-surface-raised hover:shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/50"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-action-primary-bg transition-colors group-hover:bg-action-primary-bg group-hover:text-text-inverse">
                    <ModeIcon className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold text-text-primary">
                      {mode.title}
                    </span>
                    <span className="mt-1 block text-sm leading-snug text-text-muted">
                      {mode.description}
                    </span>
                  </span>
                  <ChevronRight className="h-5 w-5 shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-action-primary-bg" />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {activeSource.sourceType === "epub" &&
      epubDetailLoading &&
      !sourceProblemDetail ? (
        <div className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading chapter status...
        </div>
      ) : null}
    </main>
  );
}
