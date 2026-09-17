import { useI18n } from "@lumoralingo/i18n/react";
import { useEffect, useState, type ComponentType } from "react";
import { Loader2 } from "lucide-react";

import { BackIconButton } from "../../components/ui";
import { ForwardArrowIcon } from "../../components/ui/DirectionalIcons";
import { CoverCard, elevatedCardClass } from "./coverCard";
import type { LearningMode, SourceCard } from "./types";

const RESUME_DOCK_AUTO_COLLAPSE_MS = 1600;

function SourceResumeFloatingDock({
  mode,
  onNavigate,
}: {
  mode: LearningMode;
  onNavigate: (path: string) => void;
}) {
  const { t } = useI18n();
  const [autoCollapsed, setAutoCollapsed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const ResumeIcon = mode.icon;
  const expanded = !autoCollapsed || hovered || focused;

  useEffect(() => {
    const collapseTimer = window.setTimeout(
      () => setAutoCollapsed(true),
      RESUME_DOCK_AUTO_COLLAPSE_MS,
    );
    return () => window.clearTimeout(collapseTimer);
  }, []);

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-5 z-[70] mx-auto w-full max-w-6xl px-5 lg:px-10"
      data-testid="source-resume-dock-frame"
    >
      <button
        type="button"
        aria-label={mode.title}
        data-expanded={expanded}
        data-testid="source-resume-dock"
        onBlur={() => setFocused(false)}
        onClick={() => onNavigate(mode.path)}
        onFocus={() => setFocused(true)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className={`pointer-events-auto ms-auto flex h-12 items-center overflow-hidden rounded-full border border-border-strong bg-surface-inverse p-1.5 text-start text-text-inverse shadow-float transition-[width] duration-300 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/60 ${
          expanded ? "w-[260px] max-w-full" : "w-12"
        }`}
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-action-primary-bg text-text-inverse">
          <ResumeIcon className="h-4 w-4" />
        </span>
        <span
          aria-hidden={!expanded}
          className={`min-w-0 overflow-hidden transition-[max-width,margin,opacity,transform] duration-300 ease-out ${
            expanded
              ? "ms-3 max-w-[250px] translate-x-0 opacity-100"
              : "ms-0 max-w-0 opacity-0 ltr:translate-x-2 rtl:-translate-x-2"
          }`}
        >
          <span className="block whitespace-nowrap text-[10px] font-bold uppercase tracking-[0.13em] text-text-inverse/65">
            {t("navigation:dashboard.source.continueSession")}
          </span>
          <span className="mt-0.5 block truncate whitespace-nowrap text-sm font-bold">
            {mode.title}
          </span>
        </span>
      </button>
    </div>
  );
}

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
  const { t, formatter } = useI18n();
  if (!activeSource) {
    return (
      <main className="relative z-10 mx-auto w-full max-w-5xl px-5 pb-20 pt-8 lg:px-10">
        <header className="mb-6 grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-3 sm:gap-4">
          <BackIconButton
            label={t("navigation:dashboard.source.backToSources")}
            onClick={onBack}
          />
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted sm:text-xs">
              {t("navigation:dashboard.source.collection")}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl">
              {collectionTitle}
            </h1>
          </div>
        </header>

        {loading && !sourcesLoaded ? (
          <LoadingSkeleton />
        ) : error && !sourcesLoaded ? (
          <div className="max-w-md rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl">
            <p className="text-sm font-semibold text-text-primary">
              {t("navigation:dashboard.errors.sourcesTitle")}
            </p>
            <p className="mt-1 text-sm text-text-muted">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-xs font-semibold text-text-inverse"
            >
              {t("navigation:dashboard.actions.retrySources")}
            </button>
          </div>
        ) : (
          <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
            <p className="text-base font-bold text-text-primary">
              {t("navigation:dashboard.errors.sourceNotFoundTitle")}
            </p>
            <p className="mt-2 text-sm leading-relaxed text-text-muted">
              {t("navigation:dashboard.errors.sourceNotFoundMessage")}
            </p>
          </div>
        )}
      </main>
    );
  }

  const sourceProblemDetail = activeSource.isProblem
    ? activeSource.problemDetail || activeSource.summary
    : null;
  const resumeMode = sourceModes.find((mode) => mode.id === "resume-last");
  const studyModes = sourceModes.filter((mode) => mode.id !== "resume-last");
  const modePickerDescription =
    activeSource.sourceType === "epub"
      ? t("navigation:dashboard.source.chooseBookMode")
      : t("navigation:dashboard.source.chooseSourceMode");

  return (
    <>
      <main className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-32 pt-8 lg:px-10">
        <div className="mb-3 sm:mb-4">
          <BackIconButton
            label={t("navigation:dashboard.source.backToSources")}
            onClick={onBack}
          />
        </div>
        <section className="mx-auto max-w-4xl" data-testid="source-detail-hero">
          <div className="grid items-center gap-6 sm:grid-cols-[210px_minmax(0,1fr)] sm:gap-8 md:grid-cols-[240px_minmax(0,1fr)] md:gap-10">
            <div
              className="mx-auto w-[180px] overflow-hidden rounded-xl sm:w-full"
              data-testid="source-detail-cover"
            >
              <CoverCard
                item={activeSource}
                imagePriority={activeSource.coverImage ? "high" : undefined}
              />
            </div>

            <div className="min-w-0" data-testid="source-detail-copy">
              <header>
                <div className="min-w-0 text-start">
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted sm:text-xs">
                    {collectionTitle} · {activeSource.sourceType} ·{" "}
                    {activeSource.stat}
                  </p>
                  <h1 className="mt-3 text-3xl font-semibold leading-tight tracking-tight text-text-primary md:text-4xl">
                    {activeSource.title}
                  </h1>
                </div>
                <div
                  className="mt-2 text-start"
                  data-testid="source-detail-secondary"
                >
                  <p className="text-sm font-semibold leading-6 text-text-secondary sm:text-base">
                    {activeSource.subtitle}
                  </p>
                  <p className="mt-5 text-sm leading-7 text-text-muted">
                    {activeSource.summary}
                  </p>
                </div>
              </header>
            </div>
          </div>
        </section>

        {sourceProblemDetail ? (
          <div className="mx-auto mt-5 max-w-2xl rounded-2xl border border-status-warning-fg/40 bg-status-warning-fg/10 p-4 shadow-soft backdrop-blur-xl">
            <p className="text-sm font-bold text-text-primary">
              {t("navigation:dashboard.errors.sourceUnavailable")}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-text-secondary">
              {sourceProblemDetail}
            </p>
          </div>
        ) : (
          <section className="mt-6" data-testid="source-mode-picker">
            <div className="flex items-end justify-between gap-4 border-b border-border-strong pb-4">
              <div>
                <h2 className="text-lg font-bold text-text-primary sm:text-xl">
                  {t("navigation:dashboard.source.studyModes")}
                </h2>
                <p className="mt-1 text-xs text-text-muted sm:text-sm">
                  {modePickerDescription}
                </p>
              </div>
              <span className="shrink-0 text-[10px] font-bold uppercase tracking-[0.14em] text-text-muted sm:text-xs">
                {t("navigation:dashboard.modeCount", {
                  count: studyModes.length,
                  formattedCount: formatter.formatNumber(studyModes.length),
                })}
              </span>
            </div>

            <div className="grid border-b border-border-strong sm:grid-cols-2">
              {studyModes.map((mode, index) => {
                const ModeIcon = mode.icon;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-label={mode.title}
                    onClick={() => onNavigateMode(mode.path)}
                    className={`group flex min-h-[148px] flex-col items-start px-5 py-6 text-start transition-colors hover:bg-surface-cardHover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg/50 sm:px-6 ${
                      index > 0
                        ? "border-t border-border-default sm:border-s sm:border-t-0"
                        : ""
                    }`}
                  >
                    <span className="flex w-full items-center justify-between">
                      <span className="flex items-center gap-3">
                        <span className="text-xs font-bold text-text-muted">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <ModeIcon className="h-5 w-5 text-action-primary-bg" />
                      </span>
                      <ForwardArrowIcon className="h-4 w-4 text-text-muted transition-transform ltr:group-hover:translate-x-1 rtl:group-hover:-translate-x-1 group-hover:text-action-primary-bg" />
                    </span>
                    <span className="mt-5 block text-base font-bold text-text-primary transition-colors group-hover:text-action-primary-bg">
                      {mode.title}
                    </span>
                    <span className="mt-1.5 block text-sm leading-6 text-text-muted">
                      {mode.description}
                    </span>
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
            {t("navigation:dashboard.source.loadingChapterStatus")}
          </div>
        ) : null}
      </main>

      {resumeMode && !sourceProblemDetail ? (
        <SourceResumeFloatingDock
          key={resumeMode.path}
          mode={resumeMode}
          onNavigate={onNavigateMode}
        />
      ) : null}
    </>
  );
}
