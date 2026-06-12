import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Clock3,
  Headphones,
  Loader2,
  TrendingUp,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import AppTopNav from "../components/layout/AppTopNav";
import { ReviewModeNavigator } from "./reviewWorkspace/ReviewModeNavigator";
import { useReviewWorkspaceData } from "./reviewWorkspace/useReviewWorkspaceData";
import {
  buildReviewLaunchHref,
  normalizeReviewTab,
  selectReviewWorkspaceMode,
  type ReviewModeId,
  type ReviewWorkspaceData,
} from "./reviewWorkspace/workspaceData";

interface ReviewHubProps {
  initialData?: Partial<ReviewWorkspaceData>;
  showTopNav?: boolean;
}

interface ModeCopy {
  title: string;
  eyebrow: string;
  description: string;
  emptyTitle: string;
  emptyDescription: string;
  cta: string;
  fallbackCta: string;
  icon: LucideIcon;
}

const RECENT_REVIEW_MODE_KEY = "lumoralingo.review.recentMode";

const MODE_COPY: Record<ReviewModeId, ModeCopy> = {
  sentence: {
    title: "Sentence Review",
    eyebrow: "SM-2 Recall",
    description:
      "Review due sentences with the existing recall flow, audio, context, and help actions unchanged.",
    emptyTitle: "Sentence queue is clear",
    emptyDescription:
      "There are no due sentence cards right now. Switch to another review mode if it has work ready.",
    cta: "Continue sentence review",
    fallbackCta: "Open sentence review",
    icon: Brain,
  },
  reading: {
    title: "Article Review",
    eyebrow: "Content Review",
    description:
      "Revisit due articles in the existing Reading experience and collect unclear words or phrases for this session.",
    emptyTitle: "Article queue is clear",
    emptyDescription:
      "No article review item is due. The next article will appear when its schedule is ready.",
    cta: "Continue article review",
    fallbackCta: "Stay in Article review",
    icon: BookOpen,
  },
  podcast: {
    title: "Podcast Review",
    eyebrow: "Listening Review",
    description:
      "Continue the existing podcast review flow for enrolled episodes without changing playback or transcript behavior.",
    emptyTitle: "Podcast queue is clear",
    emptyDescription:
      "No podcast episode is due. Podcast review will appear here when the current schedule is ready.",
    cta: "Continue podcast review",
    fallbackCta: "Stay in Podcast review",
    icon: Headphones,
  },
};

const REVIEW_STATUS_SUMMARY: Record<ReviewModeId, string[]> = {
  sentence: ["Ready", "Recall", "Audio"],
  reading: ["Ready", "Article", "Words"],
  podcast: ["Ready", "Listen", "Transcript"],
};

function ReviewWorkspaceLoading() {
  return (
    <section className="mx-auto mt-6 flex max-w-5xl items-center gap-3 rounded-[2rem] border border-border bg-surface-card/90 p-6 text-sm text-text-secondary shadow-sm backdrop-blur-xl">
      <Loader2 className="h-4 w-4 animate-spin" />
      Loading review queues...
    </section>
  );
}

function ReviewWorkspaceError() {
  return (
    <section className="mx-auto mt-6 max-w-5xl rounded-[2rem] border border-status-error-fg/30 bg-surface-card/90 p-6 shadow-sm backdrop-blur-xl">
      <p className="text-sm font-semibold text-status-error-fg">
        Review queues could not be loaded.
      </p>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        Refresh the page to try again. Existing review routes are unchanged.
      </p>
    </section>
  );
}

function ReviewWorkspaceEmpty() {
  return (
    <section className="mx-auto mt-5 flex w-full max-w-5xl flex-1 overflow-hidden rounded-[1.75rem] border border-border bg-surface-card/90 backdrop-blur-xl">
      <div className="grid flex-1 gap-0 lg:grid-cols-[1fr_15rem]">
        <div className="p-5 md:p-8">
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-canvas/70 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted">
            <CheckCircle2 className="h-3.5 w-3.5" />
            ALL CAUGHT UP
          </div>
          <h1 className="mt-5 max-w-2xl text-3xl font-semibold tracking-tight text-text-primary md:text-4xl">
            No review items right now
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-text-secondary md:text-base">
            You've finished everything currently due. Come back later, or keep
            learning from your sources.
          </p>

          <div className="mx-auto mt-8 flex max-w-sm items-end justify-center text-text-muted">
            <div className="flex h-28 w-44 items-end justify-center rounded-t-full bg-surface-canvas/75">
              <div className="mb-4 flex h-24 w-16 flex-col rounded-lg border-2 border-border bg-surface-card/80 p-3">
                <div className="mx-auto -mt-5 mb-3 h-5 w-9 rounded border border-border bg-text-muted/70" />
                <div className="space-y-3 text-xs">
                  <div className="flex items-center gap-2">
                    <span>✓</span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                  <div className="flex items-center gap-2">
                    <span>✓</span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                  <div className="flex items-center gap-2">
                    <span>✓</span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <aside className="border-t border-border bg-surface-canvas/40 p-5 lg:border-l lg:border-t-0 md:p-8">
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted">
            QUEUE STATUS
          </p>
          <div className="mt-6">
            <div className="text-4xl font-semibold tracking-tight text-text-primary">
              0
            </div>
            <div className="mt-1 text-sm text-text-secondary">due now</div>
          </div>
          <div className="mt-8 border-t border-border pt-6 text-sm leading-6 text-text-secondary">
            <div className="flex items-start gap-3">
              <Clock3 className="mt-0.5 h-5 w-5 text-text-muted" />
              <div>
                <div className="font-medium text-text-primary">
                  Next review window
                </div>
                <div>Scheduled automatically</div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}

function KeepLearning() {
  const items = [
    {
      title: "Continue reading",
      description: "Pick up where you left off in your articles.",
      href: "/reading",
      icon: BookOpen,
    },
    {
      title: "Browse podcasts",
      description: "Discover new episodes to listen to.",
      href: "/podcast",
      icon: Headphones,
    },
    {
      title: "View progress",
      description: "See your learning streaks and stats.",
      href: "/stats",
      icon: TrendingUp,
    },
  ];

  return (
    <section className="relative z-20 shrink-0 px-4 pb-[calc(var(--app-mobile-bottom-nav-height,0px)+1rem+env(safe-area-inset-bottom,0px))] md:px-8 md:pb-24">
      <div className="mx-auto max-w-5xl">
        <h2 className="text-base font-semibold text-text-primary md:text-base">
          Keep learning
        </h2>
        <div className="mt-3 grid gap-2 sm:grid-cols-3 md:gap-3">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              to={item.href}
              className="group flex min-w-0 items-center gap-3 rounded-[1.15rem] border border-border bg-surface-card/95 p-3 backdrop-blur-xl transition-colors hover:bg-surface-raised md:gap-4 md:rounded-[1.25rem] md:p-4"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-canvas text-text-secondary md:h-12 md:w-12">
                <Icon className="h-4 w-4 md:h-5 md:w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-text-primary">
                  {item.title}
                </span>
                <span className="mt-0.5 block text-xs leading-5 text-text-secondary sm:hidden md:block">
                  {item.description}
                </span>
              </span>
              <ArrowRight className="h-4 w-4 shrink-0 text-text-secondary transition-transform group-hover:translate-x-0.5" />
            </Link>
          );
        })}
        </div>
      </div>
    </section>
  );
}

function ActiveModePanel({
  activeMode,
  data,
}: {
  activeMode: ReviewModeId;
  data: ReviewWorkspaceData;
}) {
  const copy = MODE_COPY[activeMode];
  const Icon = copy.icon;
  const dueCount = data[activeMode].dueCount;
  const launchHref = buildReviewLaunchHref(activeMode, data);
  const hasDue = dueCount > 0;
  const title = hasDue ? copy.title : copy.emptyTitle;
  const description = hasDue ? copy.description : copy.emptyDescription;
  const cta = hasDue ? copy.cta : copy.fallbackCta;
  const statusItems = REVIEW_STATUS_SUMMARY[activeMode];

  if (!hasDue && activeMode !== "sentence") {
    return (
      <section className="mx-auto mt-3 flex min-h-0 w-full max-w-5xl overflow-hidden rounded-[1.25rem] border border-border bg-surface-card/85 shadow-sm backdrop-blur-xl md:mt-5 md:flex-1 md:rounded-[1.5rem]">
        <div className="grid min-h-0 flex-1 gap-0 lg:grid-cols-[1fr_15rem]">
          <div className="flex min-h-0 flex-col p-4 md:justify-between md:p-8">
            <div className="flex items-center justify-between gap-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-canvas/70 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted">
                <Icon className="h-3.5 w-3.5" />
                {copy.eyebrow}
              </div>
              <span className="hidden rounded-full border border-border bg-surface-canvas/60 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted sm:inline-flex">
                Nothing due for this mode
              </span>
            </div>

            <div className="my-4 max-w-2xl md:my-10">
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted md:text-xs md:tracking-[0.24em]">
                Review schedule
              </p>
              <h1 className="mt-2 text-[1.65rem] font-semibold leading-tight tracking-tight text-text-primary md:mt-4 md:text-5xl">
                {title}
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary md:mt-4 md:text-base md:leading-7">
                {description}
              </p>
              {activeMode === "reading" || activeMode === "podcast" ? (
                <Link
                  to={activeMode === "reading" ? "/sources" : "/podcast"}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full bg-text-primary px-5 py-3 text-sm font-semibold text-text-inverse transition-colors hover:bg-text-primary/90 sm:w-auto md:mt-6"
                >
                  {activeMode === "reading" ? "Open library" : "Open podcasts"}
                  <ArrowRight className="h-4 w-4" />
                </Link>
              ) : null}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-2xl border border-border bg-surface-canvas/55 px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                  Status
                </p>
                <p className="mt-1 whitespace-nowrap text-sm font-semibold leading-5 text-text-primary">
                  Clear
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-surface-canvas/55 px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                  Next step
                </p>
                <p className="mt-1 whitespace-nowrap text-sm font-semibold leading-5 text-text-primary">
                  Learn
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-surface-canvas/55 px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                  Schedule
                </p>
                <p className="mt-1 whitespace-nowrap text-sm font-semibold leading-5 text-text-primary">
                  Auto
                </p>
              </div>
            </div>
          </div>

          <aside className="border-t border-border bg-surface-canvas/55 p-4 lg:flex lg:flex-col lg:justify-center lg:border-l lg:border-t-0 md:p-6">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted">
                Queue Status
              </p>
              <div className="mt-3 grid grid-cols-2 gap-3 lg:mt-5 lg:block lg:space-y-6">
                <div className="flex items-baseline gap-2 sm:block">
                  <div className="text-3xl font-semibold tracking-tight text-text-primary lg:text-5xl">
                    0
                  </div>
                  <div className="mt-1 text-sm text-text-secondary">due now</div>
                </div>
                <div className="flex items-baseline gap-2 sm:block">
                  <div className="text-2xl font-semibold tracking-tight text-text-primary">
                    {data[activeMode].totalCount}
                  </div>
                  <div className="mt-1 text-sm text-text-secondary">
                    total enrolled
                  </div>
                </div>
                <div className="hidden rounded-2xl border border-border bg-surface-card/70 p-4 text-sm leading-6 text-text-secondary lg:block">
                  Next item will appear here when it is due.
                </div>
              </div>
            </div>
          </aside>
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto mt-3 flex min-h-0 w-full max-w-5xl overflow-hidden rounded-[1.25rem] border border-border bg-surface-card/85 shadow-sm backdrop-blur-xl md:mt-5 md:flex-1 md:rounded-[1.5rem]">
      <div className="grid min-h-0 flex-1 gap-0 lg:grid-cols-[1fr_15rem]">
        <div className="flex min-h-0 flex-col p-4 md:justify-between md:p-8">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-canvas/70 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted">
              <Icon className="h-3.5 w-3.5" />
              {copy.eyebrow}
            </div>
            <span className="hidden rounded-full border border-border bg-surface-canvas/60 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted sm:inline-flex">
              Session ready
            </span>
          </div>

          <div className="my-4 max-w-2xl md:my-10">
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted md:text-xs md:tracking-[0.24em]">
              Review focus
            </p>
            <h1 className="mt-2 text-[1.65rem] font-semibold leading-tight tracking-tight text-text-primary md:mt-4 md:text-5xl">
              {title}
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary md:mt-4 md:text-base md:leading-7">
              {description}
            </p>
            <Link
              to={launchHref}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full bg-text-primary px-5 py-3 text-sm font-semibold text-text-inverse transition-colors hover:bg-text-primary/90 sm:w-auto md:mt-6"
            >
              {cta}
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {statusItems.map((item, index) => (
              <div
                key={item}
                className="rounded-2xl border border-border bg-surface-canvas/55 px-4 py-3"
              >
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                  {index === 0 ? "Status" : "Focus"}
                </p>
                <p className="mt-1 whitespace-nowrap text-sm font-semibold leading-5 text-text-primary">
                  {item}
                </p>
              </div>
            ))}
          </div>
        </div>

        <aside className="border-t border-border bg-surface-canvas/55 p-4 lg:flex lg:flex-col lg:justify-center lg:border-l lg:border-t-0 md:p-6">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted">
              Queue Status
            </p>
            <div className="mt-3 grid grid-cols-2 gap-3 lg:mt-5 lg:block lg:space-y-6">
            <div className="flex items-baseline gap-2 sm:block">
              <div className="text-3xl font-semibold tracking-tight text-text-primary lg:text-5xl">
                {dueCount}
              </div>
              <div className="mt-1 text-sm text-text-secondary">due now</div>
            </div>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}

const ReviewHub = ({ initialData, showTopNav = true }: ReviewHubProps) => {
  const location = useLocation();
  const { data, loading, error } = useReviewWorkspaceData(initialData);
  const [recentMode, setRecentMode] = useState<ReviewModeId | null>(null);

  const urlMode = useMemo(
    () => normalizeReviewTab(new URLSearchParams(location.search).get("tab")),
    [location.search],
  );
  const activeMode = selectReviewWorkspaceMode(data, urlMode, recentMode);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setRecentMode(
      normalizeReviewTab(window.localStorage.getItem(RECENT_REVIEW_MODE_KEY)),
    );
  }, []);

  useEffect(() => {
    if (!activeMode || typeof window === "undefined") return;
    window.localStorage.setItem(RECENT_REVIEW_MODE_KEY, activeMode);
  }, [activeMode]);

  return (
    <div className="relative flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary">
      {showTopNav && <AppTopNav activeTab="review" />}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-surface-raised via-surface-canvas to-surface-canvas" />
        <main className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-4 pt-4 md:px-8 md:pb-6 md:pt-8">
          <div className="mx-auto flex min-h-full w-full max-w-6xl flex-1 flex-col">
            <ReviewModeNavigator activeMode={activeMode} data={data} />

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              {loading ? <ReviewWorkspaceLoading /> : null}
              {!loading && error ? <ReviewWorkspaceError /> : null}
              {!loading && !error && activeMode ? (
                <ActiveModePanel activeMode={activeMode} data={data} />
              ) : null}
              {!loading && !error && !activeMode ? (
                <ReviewWorkspaceEmpty />
              ) : null}
            </div>
          </div>
        </main>
      </div>
      {!loading && !error ? <KeepLearning /> : null}
    </div>
  );
};

export default ReviewHub;
