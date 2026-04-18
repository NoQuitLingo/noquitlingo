import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  BookOpen,
  Brain,
  Headphones,
  Loader2,
  PlayCircle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { apiGet } from "../api/auth";
import AppTopNav from "../components/layout/AppTopNav";
import { navigateBackOr } from "../utils/navigation";

type ReviewTab = "sentence" | "reading" | "podcast";

interface SentencePreviewItem {
  id: number;
  sentence_text: string;
  source_id: string;
}

interface SentenceQueueData {
  dueCount: number;
  items: SentencePreviewItem[];
}

interface ContentReviewHubItem {
  id: number;
  title: string;
  subtitle?: string | null;
  content_scope_id: string;
  current_stage: number;
  next_due_at: string;
  metadata?: Record<string, unknown>;
}

interface ContentQueueData {
  dueCount: number;
  totalCount: number;
  items: ContentReviewHubItem[];
}

interface ReviewHubData {
  sentence: SentenceQueueData;
  reading: ContentQueueData;
  podcast: ContentQueueData;
}

interface ReviewHubProps {
  initialData?: Partial<ReviewHubData>;
  showTopNav?: boolean;
}

const EMPTY_DATA: ReviewHubData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: { dueCount: 0, totalCount: 0, items: [] },
};

const TAB_META: Array<{ id: ReviewTab; label: string; icon: LucideIcon }> = [
  { id: "sentence", label: "Sentence", icon: Brain },
  { id: "reading", label: "Reading", icon: BookOpen },
  { id: "podcast", label: "Podcast", icon: Headphones },
];

const mergeInitialData = (initialData?: Partial<ReviewHubData>): ReviewHubData => ({
  sentence: {
    ...EMPTY_DATA.sentence,
    ...(initialData?.sentence || {}),
  },
  reading: {
    ...EMPTY_DATA.reading,
    ...(initialData?.reading || {}),
  },
  podcast: {
    ...EMPTY_DATA.podcast,
    ...(initialData?.podcast || {}),
  },
});

const normalizeTab = (raw: string | null): ReviewTab => {
  if (raw === "reading" || raw === "podcast") {
    return raw;
  }
  return "sentence";
};

const formatDueLabel = (value?: string) => {
  if (!value) return "Due now";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Due now";
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

const buildReadingReviewHref = (item: ContentReviewHubItem) =>
  `/reading?source_id=${encodeURIComponent(item.content_scope_id)}&review_item_id=${item.id}&review_mode=content_review`;

const SummaryCard = ({
  label,
  dueCount,
  totalCount,
  icon: Icon,
}: {
  label: string;
  dueCount: number;
  totalCount?: number;
  icon: LucideIcon;
}) => (
  <div className="rounded-2xl border border-border bg-bg-surface/90 px-4 py-4 shadow-sm backdrop-blur-sm">
    <div className="flex items-start justify-between gap-3">
      <div>
        <div className="text-[11px] uppercase tracking-[0.28em] text-text-muted">
          {label}
        </div>
        <div className="mt-2 text-3xl font-semibold text-text-primary">
          {dueCount}
        </div>
        <div className="mt-1 text-xs text-text-secondary">
          due now
          {typeof totalCount === "number" ? ` · ${totalCount} enrolled` : ""}
        </div>
      </div>
      <div className="rounded-xl border border-border bg-bg-base/80 p-2.5 text-text-secondary">
        <Icon className="h-5 w-5" />
      </div>
    </div>
  </div>
);

const QueueRow = ({
  title,
  subtitle,
  dueLabel,
  href,
  actionLabel,
}: {
  title: string;
  subtitle?: string | null;
  dueLabel: string;
  href: string;
  actionLabel: string;
}) => (
  <Link
    to={href}
    className="group flex items-center justify-between gap-4 rounded-2xl border border-border bg-bg-surface/90 px-4 py-4 transition-colors hover:border-accent-primary/40 hover:bg-bg-elevated"
  >
    <div className="min-w-0">
      <div className="text-sm font-semibold text-text-primary">{title}</div>
      <div className="mt-1 text-xs text-text-secondary">
        {subtitle || "No subtitle"}
      </div>
      <div className="mt-2 text-[11px] uppercase tracking-[0.22em] text-text-muted">
        {dueLabel}
      </div>
    </div>
    <div className="inline-flex items-center gap-2 rounded-full border border-border bg-bg-base/80 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-secondary transition-colors group-hover:border-accent-primary/30 group-hover:text-accent-primary">
      <PlayCircle className="h-3.5 w-3.5" />
      {actionLabel}
    </div>
  </Link>
);

const ReviewHub = ({ initialData, showTopNav = true }: ReviewHubProps) => {
  const location = useLocation();
  const navigate = useNavigate();
  const activeTab = useMemo(
    () => normalizeTab(new URLSearchParams(location.search).get("tab")),
    [location.search],
  );

  const [data, setData] = useState<ReviewHubData>(() =>
    mergeInitialData(initialData),
  );
  const [loading, setLoading] = useState(!initialData);

  useEffect(() => {
    if (initialData) {
      return;
    }

    let cancelled = false;
    setLoading(true);

    void Promise.all([
      apiGet("/api/review/queue?limit=4") as Promise<{
        count?: number;
        items?: SentencePreviewItem[];
      }>,
      apiGet("/api/content-review/reading/queue?limit=20") as Promise<{
        due_count?: number;
        total_count?: number;
        items?: ContentReviewHubItem[];
      }>,
      apiGet("/api/content-review/podcast/queue?limit=20") as Promise<{
        due_count?: number;
        total_count?: number;
        items?: ContentReviewHubItem[];
      }>,
    ])
      .then(([sentence, reading, podcast]) => {
        if (cancelled) return;
        setData({
          sentence: {
            dueCount: sentence.count || 0,
            items: sentence.items || [],
          },
          reading: {
            dueCount: reading.due_count || 0,
            totalCount: reading.total_count || 0,
            items: reading.items || [],
          },
          podcast: {
            dueCount: podcast.due_count || 0,
            totalCount: podcast.total_count || 0,
            items: podcast.items || [],
          },
        });
      })
      .catch((error) => {
        console.error("Failed to load review hub data:", error);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialData]);

  const setTab = (tab: ReviewTab) => {
    navigate(`/review?tab=${tab}`);
  };

  const renderSentenceTab = () => (
    <section className="space-y-4">
      <div className="rounded-2xl border border-border bg-bg-surface/90 p-5 shadow-sm backdrop-blur-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-[11px] uppercase tracking-[0.28em] text-text-muted">
              Sentence SM-2
            </div>
            <h2 className="mt-2 text-xl font-semibold text-text-primary">
              Keep the existing sentence review flow.
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
              Launch the dedicated sentence reviewer for due items, while Reading
              and Podcast keep their own queue surfaces here.
            </p>
          </div>
          <Link
            to="/review/sentences"
            className="inline-flex items-center justify-center rounded-xl border border-accent-primary/30 bg-accent-primary/10 px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em] text-accent-primary transition-colors hover:bg-accent-primary/15"
          >
            Open Sentence Review
          </Link>
        </div>
      </div>

      {data.sentence.items.length > 0 && (
        <div className="rounded-2xl border border-border bg-bg-surface/90 p-5 shadow-sm backdrop-blur-sm">
          <div className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
            Preview
          </div>
          <div className="mt-3 space-y-3">
            {data.sentence.items.map((item) => (
              <Link
                key={item.id}
                to="/review/sentences"
                className="block rounded-xl border border-border bg-bg-base/80 px-4 py-3 text-sm text-text-secondary transition-colors hover:border-accent-primary/30 hover:text-text-primary"
              >
                {item.sentence_text}
              </Link>
            ))}
          </div>
        </div>
      )}
    </section>
  );

  const renderReadingTab = () => {
    if (data.reading.totalCount === 0) {
      return (
        <div className="rounded-2xl border border-dashed border-border bg-bg-surface/80 p-6 text-sm text-text-secondary">
          No chapters are enrolled yet. Finished Reading chapters will appear
          here after their first completion.
        </div>
      );
    }

    if (data.reading.dueCount === 0) {
      return (
        <div className="rounded-2xl border border-dashed border-border bg-bg-surface/80 p-6 text-sm text-text-secondary">
          Reading chapters are enrolled, but nothing is due right now.
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {data.reading.items.map((item) => (
          <QueueRow
            key={item.id}
            title={item.title}
            subtitle={item.subtitle}
            dueLabel={formatDueLabel(item.next_due_at)}
            href={buildReadingReviewHref(item)}
            actionLabel="Review chapter"
          />
        ))}
      </div>
    );
  };

  const renderPodcastTab = () => {
    if (data.podcast.totalCount === 0) {
      return (
        <div className="rounded-2xl border border-dashed border-border bg-bg-surface/80 p-6 text-sm text-text-secondary">
          No podcast episodes are enrolled yet. Intensive listening can add due
          episodes here once they have unclear marks.
        </div>
      );
    }

    if (data.podcast.dueCount === 0) {
      return (
        <div className="rounded-2xl border border-dashed border-border bg-bg-surface/80 p-6 text-sm text-text-secondary">
          Podcast review is enrolled, but nothing is due right now.
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {data.podcast.items.map((item) => (
          <QueueRow
            key={item.id}
            title={item.title}
            subtitle={item.subtitle}
            dueLabel={formatDueLabel(item.next_due_at)}
            href={`/review/podcast/${item.id}`}
            actionLabel="Review episode"
          />
        ))}
      </div>
    );
  };

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-bg-base text-text-primary">
      {showTopNav && (
        <div className="hidden md:block">
          <AppTopNav activeTab="review" />
        </div>
      )}

      <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-bg-elevated via-bg-base to-bg-base" />
        <div className="pointer-events-none absolute inset-0 opacity-[0.03]" style={{ backgroundImage: "linear-gradient(rgb(var(--color-border-default-rgb) / 0.7) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.7) 1px, transparent 1px)", backgroundSize: "72px 72px" }} />

        <header
          className="relative z-10 flex shrink-0 items-center justify-between border-b border-border bg-bg-base/90 px-4 pb-3 backdrop-blur-md"
          style={{
            paddingTop: "calc(env(safe-area-inset-top) + 0.75rem)",
            minHeight: "calc(3.5rem + env(safe-area-inset-top))",
          }}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigateBackOr(navigate)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg-surface/95 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>
            <div>
              <div className="text-[11px] uppercase tracking-[0.3em] text-text-muted">
                Review
              </div>
              <h1 className="mt-1 text-lg font-semibold text-text-primary">
                Split your review work by unit, not by accident.
              </h1>
            </div>
          </div>
        </header>

        <main className="relative z-10 flex-1 overflow-y-auto px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] pt-4 md:px-6 md:pt-6">
          <div className="mx-auto max-w-6xl space-y-5">
            <section className="grid gap-3 md:grid-cols-3">
              <SummaryCard
                label="Sentence"
                dueCount={data.sentence.dueCount}
                icon={Brain}
              />
              <SummaryCard
                label="Reading"
                dueCount={data.reading.dueCount}
                totalCount={data.reading.totalCount}
                icon={BookOpen}
              />
              <SummaryCard
                label="Podcast"
                dueCount={data.podcast.dueCount}
                totalCount={data.podcast.totalCount}
                icon={Headphones}
              />
            </section>

            <section className="rounded-3xl border border-border bg-bg-surface/85 p-3 shadow-sm backdrop-blur-sm md:p-4">
              <div className="flex flex-wrap gap-2">
                {TAB_META.map(({ id, label, icon: Icon }) => {
                  const isActive = activeTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTab(id)}
                      className={`inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.18em] transition-colors ${
                        isActive
                          ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/15"
                          : "border border-border bg-bg-base/85 text-text-secondary hover:border-accent-primary/30 hover:text-text-primary"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  );
                })}
              </div>

              <div className="mt-4">
                {loading ? (
                  <div className="flex min-h-[220px] items-center justify-center">
                    <div className="inline-flex items-center gap-3 rounded-full border border-border bg-bg-base/80 px-4 py-2 text-xs uppercase tracking-[0.22em] text-text-muted">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading review queues
                    </div>
                  </div>
                ) : activeTab === "reading" ? (
                  renderReadingTab()
                ) : activeTab === "podcast" ? (
                  renderPodcastTab()
                ) : (
                  renderSentenceTab()
                )}
              </div>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
};

export default ReviewHub;
