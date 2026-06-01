import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BookOpen,
  Brain,
  Clock3,
  Headphones,
  Settings,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { apiGet } from "../api/auth";
import AppTopNav from "../components/layout/AppTopNav";

type ReviewModeId = "sentence" | "reading" | "podcast";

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

interface ModeTone {
  badge: string;
  button: string;
  card: string;
  icon: string;
  wash: string;
}

interface ReviewModeCardData {
  id: ReviewModeId;
  title: string;
  description: string;
  dueCount: number;
  href: string;
  icon: LucideIcon;
  queueMeta: string;
  queueMetaCompact: string;
  secondaryHref: string;
  secondaryLabel: string;
  secondaryText: string;
  startLabel: string;
  details: string[];
  tone: ModeTone;
}

const EMPTY_DATA: ReviewHubData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: { dueCount: 0, totalCount: 0, items: [] },
};

const TONE_STYLES: Record<ReviewModeId, ModeTone> = {
  sentence: {
    badge: "border-border bg-surface-canvas/75 text-text-secondary",
    button:
      "border border-border bg-surface-canvas/75 text-text-primary hover:bg-surface-raised",
    card: "hover:border-border-hover hover:shadow-lg",
    icon: "bg-surface-canvas/75 text-text-secondary ring-border",
    wash: "from-surface-raised/70 via-transparent to-transparent",
  },
  reading: {
    badge: "border-border bg-surface-canvas/75 text-text-secondary",
    button:
      "border border-border bg-surface-canvas/75 text-text-primary hover:bg-surface-raised",
    card: "hover:border-border-hover hover:shadow-lg",
    icon: "bg-surface-canvas/75 text-text-secondary ring-border",
    wash: "from-surface-raised/70 via-transparent to-transparent",
  },
  podcast: {
    badge: "border-border bg-surface-canvas/75 text-text-secondary",
    button:
      "border border-border bg-surface-canvas/75 text-text-primary hover:bg-surface-raised",
    card: "hover:border-border-hover hover:shadow-lg",
    icon: "bg-surface-canvas/75 text-text-secondary ring-border",
    wash: "from-surface-raised/70 via-transparent to-transparent",
  },
};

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

const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

const formatDueLabel = (count: number) =>
  count > 0 ? `${count} due now` : "Nothing due now";

const formatDueCompactLabel = (count: number) =>
  count > 0 ? `${count} due` : "0 due";

const QUEUE_SHORT_TITLES: Record<ReviewModeId, string> = {
  sentence: "Sentence",
  reading: "Article",
  podcast: "Podcast",
};

const estimateReviewTime = (mode: ReviewModeId, dueCount: number) => {
  if (dueCount <= 0) return "Anytime";

  if (mode === "sentence") {
    return `~${Math.max(5, Math.ceil(dueCount / 7))} min`;
  }

  if (mode === "reading") {
    return `~${Math.max(10, Math.round(dueCount * 0.38))} min`;
  }

  return `~${Math.max(8, dueCount * 8)} min`;
};

const buildReadingReviewHref = (item: ContentReviewHubItem) =>
  `/reading?source_id=${encodeURIComponent(item.content_scope_id)}&review_item_id=${item.id}&review_mode=content_review`;

const buildModeCards = (data: ReviewHubData): ReviewModeCardData[] => {
  const readingHref =
    data.reading.dueCount > 0 && data.reading.items[0]
      ? buildReadingReviewHref(data.reading.items[0])
      : "/reading";
  const podcastHref =
    data.podcast.dueCount > 0 && data.podcast.items[0]
      ? `/review/podcast/${data.podcast.items[0].id}`
      : "/podcast";

  return [
    {
      id: "sentence",
      title: "Sentence Review",
      description: "Practice due sentences with quick recall drills.",
      dueCount: data.sentence.dueCount,
      href: "/review/sentences",
      icon: Brain,
      queueMeta: pluralize(data.sentence.dueCount, "ready item"),
      queueMetaCompact: `${data.sentence.dueCount} ready`,
      secondaryHref: "/review/sentences",
      secondaryLabel: "View queue",
      secondaryText: "Fast recall drills",
      startLabel: "Start sentence review",
      details: [
        `${estimateReviewTime("sentence", data.sentence.dueCount)} estimated`,
        "Flashcard recall",
      ],
      tone: TONE_STYLES.sentence,
    },
    {
      id: "reading",
      title: "Article Review",
      description:
        "Revisit articles, highlights, vocabulary, and main ideas in context.",
      dueCount: data.reading.dueCount,
      href: readingHref,
      icon: BookOpen,
      queueMeta: pluralize(data.reading.totalCount, "enrolled article"),
      queueMetaCompact: `${data.reading.totalCount} enrolled`,
      secondaryHref: "/reading",
      secondaryLabel: "Browse articles",
      secondaryText: "Reading + comprehension",
      startLabel: "Start article review",
      details: [
        `${estimateReviewTime("reading", data.reading.dueCount)} estimated`,
        pluralize(data.reading.totalCount, "enrolled article"),
      ],
      tone: TONE_STYLES.reading,
    },
    {
      id: "podcast",
      title: "Podcast Review",
      description:
        "Replay audio segments, review transcripts, and practice listening recall.",
      dueCount: data.podcast.dueCount,
      href: podcastHref,
      icon: Headphones,
      queueMeta: pluralize(data.podcast.totalCount, "enrolled episode"),
      queueMetaCompact: `${data.podcast.totalCount} enrolled`,
      secondaryHref: "/podcast",
      secondaryLabel: "Browse podcasts",
      secondaryText: "Listening + transcript",
      startLabel: "Start podcast review",
      details: [
        `${estimateReviewTime("podcast", data.podcast.dueCount)} estimated`,
        pluralize(data.podcast.totalCount, "enrolled episode"),
      ],
      tone: TONE_STYLES.podcast,
    },
  ];
};

const ReviewModeCard = ({ mode }: { mode: ReviewModeCardData }) => {
  const Icon = mode.icon;

  return (
    <article
      className={`group relative overflow-hidden rounded-[2rem] border border-border bg-surface-card/95 shadow-xl backdrop-blur-xl transition-all duration-300 hover:-translate-y-1 ${mode.tone.card}`}
    >
      <div className={`pointer-events-none absolute -right-12 -top-14 h-40 w-40 rounded-full bg-gradient-radial ${mode.tone.wash} blur-2xl`} />
      <Link to={mode.href} className="relative block p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className={`flex h-12 w-12 items-center justify-center rounded-2xl ring-1 ${mode.tone.icon}`}>
            <Icon className="h-5 w-5" />
          </div>
          <div className="flex flex-col items-end gap-2">
            <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${mode.tone.badge}`}>
              {formatDueLabel(mode.dueCount)}
            </span>
          </div>
        </div>

        <h2 className="mt-5 text-2xl font-semibold tracking-tight text-text-primary">
          {mode.title}
        </h2>
        <p className="mt-3 min-h-[3rem] text-sm leading-6 text-text-secondary">
          {mode.description}
        </p>

        <div className="mt-5 flex flex-wrap gap-2">
          {mode.details.map((detail) => (
            <span
              key={detail}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-canvas/70 px-3 py-1.5 text-xs font-medium text-text-secondary"
            >
              <Clock3 className="h-3.5 w-3.5" />
              {detail}
            </span>
          ))}
        </div>

        <span
          className={`mt-6 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold transition-all ${mode.tone.button}`}
        >
          {mode.startLabel}
          <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      </Link>

      <div className="relative flex items-center justify-between gap-3 border-t border-border px-5 py-3 text-xs text-text-secondary sm:px-6">
        <span>{mode.secondaryText}</span>
        <Link
          to={mode.secondaryHref}
          className="font-semibold text-text-primary transition-colors hover:text-text-secondary"
        >
          {mode.secondaryLabel}
        </Link>
      </div>
    </article>
  );
};

const QueueOverview = ({ modes }: { modes: ReviewModeCardData[] }) => (
  <div className="mt-4 border-t border-border pt-4">
    <div className="mb-2 flex items-center justify-between gap-3">
      <p className="text-sm font-semibold text-text-primary">Queue overview</p>
      <p className="text-xs text-text-muted">Due now by review type</p>
    </div>

    <div className="overflow-hidden rounded-2xl border border-border bg-surface-canvas/45">
      <div className="grid grid-cols-3 divide-x divide-border">
      {modes.map((mode) => (
        <Link
          key={mode.id}
          to={mode.href}
          className="min-w-0 px-2 py-2 text-center transition-colors hover:bg-surface-raised sm:px-4 sm:py-3"
        >
          <div className="truncate text-[11px] font-semibold text-text-primary sm:text-sm">
            <span className="sm:hidden">{QUEUE_SHORT_TITLES[mode.id]}</span>
            <span className="hidden sm:inline">{mode.title}</span>
          </div>
          <div className="mt-1 text-[11px] font-medium text-text-secondary sm:text-xs">
            <span className="sr-only">Due</span>
            <span className="sm:hidden">{formatDueCompactLabel(mode.dueCount)}</span>
            <span className="hidden sm:inline">{formatDueLabel(mode.dueCount)}</span>
          </div>
          <div className="mt-0.5 truncate text-[10px] text-text-muted sm:text-xs">
            <span className="sr-only">Total</span>
            <span className="sm:hidden">{mode.queueMetaCompact}</span>
            <span className="hidden sm:inline">{mode.queueMeta}</span>
          </div>
        </Link>
      ))}
      </div>
    </div>
  </div>
);

const ReviewHub = ({ initialData, showTopNav = true }: ReviewHubProps) => {
  const [data, setData] = useState<ReviewHubData>(() =>
    mergeInitialData(initialData),
  );

  useEffect(() => {
    if (initialData) {
      return;
    }

    let cancelled = false;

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
      });

    return () => {
      cancelled = true;
    };
  }, [initialData]);

  const modes = useMemo(() => buildModeCards(data), [data]);
  const totalDue = modes.reduce((sum, mode) => sum + mode.dueCount, 0);
  const readyModeCount = modes.filter((mode) => mode.dueCount > 0).length;
  const readySummary =
    totalDue > 0
      ? `You have ${pluralize(totalDue, "item")} ready across ${pluralize(readyModeCount, "review mode")}.`
      : "No review queue is due right now.";

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary flex flex-col">
      {showTopNav && <AppTopNav activeTab="review" />}

      <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-surface-raised via-surface-canvas to-surface-canvas" />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.03]"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.7) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.7) 1px, transparent 1px)",
            backgroundSize: "72px 72px",
          }}
        />

        <main className="relative z-10 flex-1 min-h-0 overflow-y-auto px-4 pb-[calc(var(--app-mobile-bottom-nav-height,0px)+1.5rem+env(safe-area-inset-bottom,0px))] pt-4 md:p-12 md:pb-12">
          <div className="mx-auto max-w-6xl space-y-5">
            <section className="rounded-[2rem] border border-border bg-surface-card/85 p-4 shadow-lg backdrop-blur-xl md:p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-semibold text-action-primary-bg">
                      Review
                    </p>
                    <Link
                      to="/settings"
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full border border-border bg-surface-canvas/75 px-3 py-1.5 text-xs font-semibold text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary lg:hidden"
                    >
                      <Settings className="h-3.5 w-3.5" />
                      Review settings
                    </Link>
                  </div>
                  <h1 className="mt-2 max-w-3xl text-2xl font-semibold tracking-tight text-text-primary md:text-3xl">
                    Choose a review mode and continue your learning queue.
                  </h1>
                  <p className="mt-3 max-w-2xl text-sm leading-6 text-text-secondary">
                    {readySummary}
                  </p>
                </div>

                <Link
                  to="/settings"
                  className="hidden shrink-0 items-center justify-center gap-2 rounded-full border border-border bg-surface-canvas/75 px-4 py-2.5 text-sm font-semibold text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary lg:inline-flex"
                >
                  <Settings className="h-4 w-4" />
                  Review settings
                </Link>
              </div>
              <QueueOverview modes={modes} />
            </section>

            <section className="grid gap-4 lg:grid-cols-3">
              {modes.map((mode) => (
                <ReviewModeCard
                  key={mode.id}
                  mode={mode}
                />
              ))}
            </section>
          </div>
        </main>
      </div>
    </div>
  );
};

export default ReviewHub;
