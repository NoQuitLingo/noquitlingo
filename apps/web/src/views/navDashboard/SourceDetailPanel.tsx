import type { ComponentType } from "react";
import { ChevronLeft, Loader2 } from "lucide-react";

import {
  backButtonClass,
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
          <div className="rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl sm:max-w-md">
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
              This source may have been removed or is not available in the current collection.
            </p>
          </div>
        )}
      </main>
    );
  }

  const sourceProblemDetail = activeSource.isProblem
    ? activeSource.problemDetail || activeSource.summary
    : null;

  return (
    <main className="relative z-10 mx-auto w-full max-w-5xl px-5 pb-20 pt-8 lg:px-10">
      <button type="button" onClick={onBack} className={`${backButtonClass} mb-6`}>
        <ChevronLeft className="h-4 w-4" />
        <span>Back to Sources</span>
      </button>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-8">
        <div className="mx-auto w-full max-w-[128px] lg:mx-0 lg:max-w-none">
          <CoverCard
            item={activeSource}
            imagePriority={activeSource.coverImage ? "high" : undefined}
          />
        </div>
        <div>
          <p className="mb-3 inline-flex items-center gap-1 rounded-full border border-border-default bg-surface-canvas px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
            {collectionTitle}
          </p>
          <h1 className="mb-2 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-5xl">
            {activeSource.title}
          </h1>
          <p className="mb-4 text-sm text-text-muted sm:mb-5 sm:text-lg">
            {activeSource.subtitle}
          </p>
          <p className="mb-6 max-w-2xl text-sm leading-relaxed text-text-secondary line-clamp-2 sm:mb-8 sm:text-base sm:line-clamp-none">
            {activeSource.summary}
          </p>

          {sourceProblemDetail ? (
            <div className="rounded-2xl border border-status-warning-fg/40 bg-status-warning-fg/10 p-4 shadow-soft backdrop-blur-xl">
              <p className="text-sm font-bold text-text-primary">
                Source unavailable
              </p>
              <p className="mt-1 text-sm leading-relaxed text-text-secondary">
                {sourceProblemDetail}
              </p>
            </div>
          ) : (
            <>
              <div className="mb-3 flex items-center justify-between sm:mb-4">
                <h2 className="text-lg font-bold text-text-primary">Study Modes</h2>
                <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Select to start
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
                      className="group rounded-2xl border border-border bg-surface-card/95 p-4 text-left shadow-soft backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-action-primary-bg/30 hover:shadow-card"
                    >
                      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-surface-canvas text-text-primary transition group-hover:bg-action-primary-bg group-hover:text-text-inverse">
                        <ModeIcon className="h-5 w-5" />
                      </div>
                      <p className="mb-1 font-bold text-text-primary">{mode.title}</p>
                      <p className="text-sm text-text-muted">{mode.description}</p>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {activeSource.sourceType === "epub" && epubDetailLoading && !sourceProblemDetail ? (
            <div className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading chapter status...
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
