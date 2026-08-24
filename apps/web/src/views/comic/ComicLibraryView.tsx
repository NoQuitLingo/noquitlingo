import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, Images, Loader2, RefreshCw } from "lucide-react";
import {
  deriveVisualReadingCardState,
  getVisualReadingProblemText,
  getVisualReadingProgressInfo,
  sortVisualReadingItems,
  type VisualReadingCardState,
} from "@lumoralingo/shared";

import {
  listComics,
  refreshVisualReadingIndex,
  type ComicCatalogItem,
} from "../../api/comic";
import AppTopNav from "../../components/layout/AppTopNav";
import { trackEvent } from "../../utils/analyticsTracker";
import { navigateBackOr } from "../../utils/navigation";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import {
  backButtonClass,
  CoverArtwork,
  elevatedCardClass,
  withTone,
} from "../navDashboard/coverCard";
import { useDetailedLearningContextSource } from "../../learningContext/useDetailedLearningContextSource";
import { libraryContext } from "@lumoralingo/shared";
import { emitLearningContextEvent } from "../../utils/learningContext";

const getComicItemId = (item: ComicCatalogItem, index: number) =>
  String(item.id || item.filename || `comic-${index}`).trim();

const formatLastRead = (value?: string | null) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
};

const getProblemCopy = (item: ComicCatalogItem) => {
  const metadata =
    item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const parts = [
    getVisualReadingProblemText(item),
    typeof metadata.problem_detail === "string"
      ? metadata.problem_detail
      : null,
    typeof metadata.recommended_action === "string"
      ? metadata.recommended_action
      : null,
  ];
  return [
    ...new Set(parts.filter((part): part is string => Boolean(part?.trim()))),
  ].join(" · ");
};

const stateLabel: Record<VisualReadingCardState, string> = {
  continue: "Continue",
  new: "New",
  completed: "Completed",
  unreadable: "Unreadable",
};

const sectionCopy: Record<
  VisualReadingCardState,
  { title: string; empty: string }
> = {
  continue: {
    title: "Recently read",
    empty: "No in-progress comics yet.",
  },
  new: {
    title: "New",
    empty: "No unread comics right now.",
  },
  completed: {
    title: "Completed",
    empty: "Completed comics will stay discoverable here.",
  },
  unreadable: {
    title: "Problem files",
    empty: "No problem archives found.",
  },
};

export default function ComicLibraryView() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ComicCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadComics = useCallback(
    async (reason: "initial" | "retry" = "initial") => {
      if (reason === "retry") {
        trackEvent({
          event_name: "visual_reading_retry_catalog_load",
          module: "visual_reading",
          action: "retry_catalog_load",
          source_type: "comic",
          content_id: "visual-reading",
        });
      }
      setLoading(true);
      setError(null);
      try {
        if (reason === "retry") {
          await refreshVisualReadingIndex();
        }
        const payload = await listComics();
        setItems(Array.isArray(payload.items) ? payload.items : []);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load comics");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    trackEvent({
      event_name: "visual_reading_open_collection",
      module: "visual_reading",
      action: "open_collection",
      source_type: "comic",
      content_id: "visual-reading",
    });
    void loadComics();
  }, [loadComics]);

  const sortedItems = useMemo(() => sortVisualReadingItems(items), [items]);
  const sections = useMemo(
    () =>
      (["continue", "new", "completed", "unreadable"] as const).map(
        (state) => ({
          state,
          ...sectionCopy[state],
          items: sortedItems.filter(
            (item) => deriveVisualReadingCardState(item) === state,
          ),
        }),
      ),
    [sortedItems],
  );
  const readableCount = sortedItems.filter(
    (item) => deriveVisualReadingCardState(item) !== "unreadable",
  ).length;
  const completedCount =
    sections.find((section) => section.state === "completed")?.items.length ||
    0;

  const openComic = useCallback(
    (item: ComicCatalogItem, index: number) => {
      const id = getComicItemId(item, index);
      const state = deriveVisualReadingCardState(item);
      if (!id || state === "unreadable") return;
      trackEvent({
        event_name:
          state === "continue"
            ? "visual_reading_resume_comic"
            : "visual_reading_open_comic",
        module: "visual_reading",
        action: state === "continue" ? "resume_comic" : "open_comic",
        source_type: "comic",
        content_id: id,
        attributes: { card_state: state },
      });
      emitLearningContextEvent(
        libraryContext.events.itemOpened({
          sourceId: "web:comic-library",
          resource: {
            type: "comic",
            id,
            title: item.title || item.filename,
          },
          librarySource: {
            id: "visual-reading",
            title: "Comics",
            type: "comic",
          },
          mode: state === "continue" ? "resume" : "read",
        }),
      );
      navigate(`/comic/${encodeURIComponent(id)}`);
    },
    [navigate],
  );

  useDetailedLearningContextSource({
    ownerId: "web:comic-library",
    domain: "comic",
    kind: "comic",
    title: "Comics",
    data: {
      loading,
      error: Boolean(error),
      comicCount: sortedItems.length,
      readableCount,
      completedCount,
      sections: sections.map((section) => ({
        state: section.state,
        count: section.items.length,
      })),
      comics: sortedItems.slice(0, 12).map((item, index) => ({
        id: getComicItemId(item, index),
        title: item.title || item.filename,
        state: deriveVisualReadingCardState(item),
        pageCount: item.page_count,
        progressPercent: item.progress_percent,
      })),
    },
  });

  return (
    <div className="h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary flex flex-col">
      <AppTopNav activeTab="home" onHomeClick={() => navigate("/nav")} />
      <main className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="relative z-10 mx-auto w-full max-w-6xl px-5 py-8 lg:px-10">
          <div className="mb-6 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() =>
                navigateBackOr(navigate, "/nav?collection=visual-reading")
              }
              className={backButtonClass}
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Back</span>
            </button>
            <button
              type="button"
              onClick={() => void loadComics("retry")}
              className="inline-flex items-center gap-2 rounded-full border border-border-default bg-surface-card px-3 py-2 text-xs font-bold uppercase tracking-wider text-text-secondary shadow-soft transition hover:bg-surface-raised hover:text-text-primary"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Refresh library
            </button>
          </div>

          <div className="mb-8">
            <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-border-default bg-surface-raised px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
              <Images className="h-3.5 w-3.5" />
              Visual Reading
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
              Local comics
            </h1>
            <p className="mt-2 max-w-2xl text-text-muted">
              Resume recent comics, revisit completed stories, and spot local
              archive problems.
            </p>
          </div>

          {loading ? (
            <div className="flex items-center gap-3 rounded-2xl border border-border-default bg-surface-card/95 p-4 text-sm text-text-muted shadow-soft backdrop-blur-xl">
              <Loader2 className="h-4 w-4 animate-spin text-action-primary-bg" />
              Loading comics...
            </div>
          ) : error ? (
            <div className={`${elevatedCardClass} max-w-lg p-5`}>
              <p className="text-sm font-semibold text-text-primary">
                Comic catalog unavailable
              </p>
              <p className="mt-1 text-sm text-text-muted">{error}</p>
              <button
                type="button"
                onClick={() => void loadComics("retry")}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                <RefreshCw className="h-4 w-4" />
                Retry catalog load
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-action-primary-bg">
                <Images className="h-6 w-6" />
              </div>
              <p className="text-base font-bold text-text-primary">
                Add comics or image-page EPUBs to start visual reading.
              </p>
              <p className="mt-2 text-sm leading-relaxed text-text-muted">
                Put CBZ, ZIP, CBR, RAR, or image-page EPUB files in the local
                Visual Reading library, then refresh to scan them.
              </p>
            </div>
          ) : (
            <div className="space-y-9">
              <p className="text-sm font-semibold text-text-muted">
                {readableCount} readable, {completedCount} completed,{" "}
                {items.length - readableCount} needing attention
              </p>
              {sections.map((section) =>
                section.items.length > 0 ? (
                  <section key={section.state}>
                    <div className="mb-4 flex items-end justify-between gap-3">
                      <div>
                        <h2 className="text-lg font-bold text-text-primary">
                          {section.title}
                        </h2>
                        <p className="text-xs text-text-muted">
                          {section.items.length}{" "}
                          {section.items.length === 1 ? "item" : "items"}
                        </p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                      {section.items.map((item, index) => {
                        const id = getComicItemId(item, index);
                        const title =
                          item.title || item.filename || "Untitled comic";
                        const state = deriveVisualReadingCardState(item);
                        const problemText = getProblemCopy(item);
                        const progress = getVisualReadingProgressInfo(item);
                        const coverUrl = resolveCoverImageUrl(
                          item.thumbnail_url,
                        );
                        const lastRead = formatLastRead(
                          item.last_read_at || item.progress?.updated_at,
                        );
                        const canOpen = state !== "unreadable";
                        const content = (
                          <>
                            <div
                              className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${withTone(index)} shadow-soft transition-all duration-300 group-hover:-translate-y-1 group-hover:shadow-card`}
                            >
                              {coverUrl ? (
                                <CoverArtwork
                                  src={coverUrl}
                                  className="absolute inset-0 h-full w-full object-cover"
                                />
                              ) : (
                                <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-surface-card-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-surface-card-rgb)/0.32),transparent_42%)]" />
                              )}
                              <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/30 via-transparent to-surface-raised/35" />
                              <div className="absolute left-2 top-2 rounded-full border border-border-default bg-surface-card/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-primary">
                                {stateLabel[state]}
                              </div>
                              <div className="absolute right-2 top-2 rounded-full border border-border-default bg-surface-card/90 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-muted">
                                {item.format || "Comic"}
                              </div>
                              {item.page_count && item.page_count > 0 ? (
                                <div className="absolute inset-x-3 bottom-3 flex justify-end text-text-inverse">
                                  <span className="rounded-full bg-action-primary-bg/35 px-2 py-1 text-[10px] font-semibold backdrop-blur-sm">
                                    {item.page_count} pages
                                  </span>
                                </div>
                              ) : null}
                            </div>
                            <div className="mt-3 min-h-[88px]">
                              <p className="line-clamp-2 text-xs font-bold leading-snug text-text-primary sm:text-sm">
                                {title}
                              </p>
                              <p className="mt-1 line-clamp-2 text-[11px] text-text-muted sm:text-xs">
                                {problemText ||
                                  progress?.label ||
                                  `${(item.format || "comic").toUpperCase()} comic`}
                              </p>
                              {lastRead ? (
                                <p className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                                  Last read {lastRead}
                                </p>
                              ) : null}
                              {progress && state === "continue" ? (
                                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-raised">
                                  <div
                                    className="h-full rounded-full bg-action-primary-bg"
                                    style={{
                                      width: `${Math.max(progress.percent, 4)}%`,
                                    }}
                                  />
                                </div>
                              ) : null}
                              {canOpen ? (
                                <p className="mt-2 text-[10px] font-bold uppercase tracking-wider text-action-primary-bg">
                                  {state === "completed"
                                    ? "Reread"
                                    : state === "continue"
                                      ? "Resume"
                                      : "Start"}
                                </p>
                              ) : null}
                            </div>
                          </>
                        );

                        return canOpen ? (
                          <button
                            key={id}
                            type="button"
                            onClick={() => openComic(item, index)}
                            className="group text-left"
                          >
                            {content}
                          </button>
                        ) : (
                          <div key={id} className="group text-left opacity-90">
                            {content}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null,
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
