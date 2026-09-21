import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Images, Loader2, RefreshCw } from "lucide-react";
import {
  message as describeMessage,
  type LocaleFormatter,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import {
  assertReadRefreshSucceeded,
  deriveVisualReadingCardState,
  getVisualReadingProblemReason,
  getVisualReadingProgressInfo,
  sortVisualReadingItems,
  useComicLibraryReadModel,
  type VisualReadingCardState,
  type VisualReadingProblemReason,
} from "@lumoralingo/shared";

import { refreshVisualReadingIndex } from "../../api/comic";
import AppTopNav from "../../components/layout/AppTopNav";
import { LibraryCategoryNav } from "../../components/library/LibraryCategoryNav";
import { trackEvent } from "../../utils/analyticsTracker";
import { navigateBackOr } from "../../utils/navigation";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import {
  backButtonClass,
  CoverArtwork,
  elevatedCardClass,
  withTone,
} from "../navDashboard/coverCard";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { libraryActivity } from "@lumoralingo/shared/current-activity";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import { authFetch } from "../../api/auth";
import { authService } from "@lumoralingo/api";
import { useToast } from "../../components/ui/Toast";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";

type LibraryComic = ReturnType<
  typeof useComicLibraryReadModel
>["data"]["items"][number];
const getComicItemId = (item: LibraryComic, index: number) =>
  String(item.id || `comic-${index}`).trim();

const formatLastRead = (
  value: string | null | undefined,
  formatter: LocaleFormatter,
) =>
  value
    ? formatter.formatInstant(value, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }) || null
    : null;

const PROBLEM_MESSAGE_KEYS: Record<VisualReadingProblemReason, MessageKey> = {
  missing_file: "content:comic.problems.missingFile",
  no_readable_pages: "content:comic.problems.noReadablePages",
  unsupported_format: "content:comic.problems.unsupportedFormat",
  unreadable_archive: "content:comic.problems.unreadableArchive",
  generic_unreadable: "content:comic.problems.genericUnreadable",
  empty_archive: "content:comic.problems.emptyArchive",
};

const STATE_MESSAGE_KEYS: Record<VisualReadingCardState, MessageKey> = {
  continue: "content:comic.states.continue",
  new: "content:comic.states.new",
  completed: "content:comic.states.completed",
  unreadable: "content:comic.states.unreadable",
};

const SECTION_MESSAGE_KEYS: Record<VisualReadingCardState, MessageKey> = {
  continue: "content:comic.sections.recent",
  new: "content:comic.sections.new",
  completed: "content:comic.sections.completed",
  unreadable: "content:comic.sections.problems",
};

export default function ComicLibraryView() {
  const { formatMessage, formatter, t, locale } = useI18n();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const library = useComicLibraryReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    locale,
    queryClient: getWebClientReadQueryClient(),
  });
  const { items, isRefreshing: loading } = library.data;
  const [indexError, setIndexError] = useState<{
    message: MessageDescriptor;
    isCurrent: () => boolean;
  } | null>(null);
  const error = indexError?.isCurrent()
    ? indexError.message
    : library.data.failure
      ? describeMessage("content:comic.libraryFailed")
      : null;
  const { refresh } = library.actions;
  const refreshFlight = useRef<object | null>(null);
  useEffect(
    () => () => {
      refreshFlight.current = null;
    },
    [],
  );

  const loadComics = useCallback(
    async (reason: "refresh" | "retry") => {
      if (refreshFlight.current) return;
      const flight = {};
      refreshFlight.current = flight;
      if (reason === "refresh") {
        trackEvent({
          event_name: "visual_reading_retry_catalog_load",
          module: "visual_reading",
          action: "retry_catalog_load",
          source_type: "comic",
          content_id: "visual-reading",
        });
      }
      setIndexError(null);
      const runtimeCurrent = authService.captureRuntimeGuard();
      const isCurrent = () =>
        refreshFlight.current === flight && runtimeCurrent();
      try {
        if (reason === "refresh") {
          await refreshVisualReadingIndex();
        }
        if (isCurrent()) assertReadRefreshSucceeded(await refresh());
      } catch (err) {
        const feedback = resolveWebActionFailure(
          err,
          {
            titleDescriptor: describeMessage(
              "content:comic.libraryUnavailable",
            ),
            messageDescriptor: describeMessage("content:comic.libraryFailed"),
          },
          { operation: "comic.library.load" },
        );
        if (isCurrent()) {
          if (library.data.hasContent)
            addToast(t("common:refreshFailures.library"), "info", 4500);
          else
            setIndexError({
              message: feedback.messageDescriptor,
              isCurrent: runtimeCurrent,
            });
        }
      } finally {
        if (refreshFlight.current === flight) refreshFlight.current = null;
      }
    },
    [addToast, library.data.hasContent, refresh, t],
  );

  useEffect(() => {
    trackEvent({
      event_name: "visual_reading_open_collection",
      module: "visual_reading",
      action: "open_collection",
      source_type: "comic",
      content_id: "visual-reading",
    });
  }, []);

  const sortedItems = useMemo(
    () => sortVisualReadingItems(items, formatter.compare),
    [formatter, items],
  );
  const sections = useMemo(
    () =>
      (["continue", "new", "completed", "unreadable", "unknown"] as const).map(
        (state) => ({
          state,
          items: sortedItems.filter((item) => {
            const cardState = deriveVisualReadingCardState(item);
            return (
              (item.progressKnown || cardState === "unreadable"
                ? cardState
                : "unknown") === state
            );
          }),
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
    (item: LibraryComic, index: number) => {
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
      libraryActivity.itemOpened({
        sourceId: "web:comic-library",
        resource: {
          type: "comic",
          id,
          title: item.title,
        },
        librarySource: {
          id: "visual-reading",
          title: t("content:comic.title"),
          type: "comic",
        },
        mode: state === "continue" ? "resume" : "read",
      });
      navigate(`/comic/${encodeURIComponent(id)}`);
    },
    [navigate, t],
  );

  useDetailedActivitySource({
    ownerId: "web:comic-library",
    domain: "comic",
    activity: "browsing",
    title: t("content:comic.title"),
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
        title: item.title,
        state: deriveVisualReadingCardState(item),
        pageCount: item.page_count,
        progressPercent: getVisualReadingProgressInfo(item)?.percent,
      })),
    },
  });

  return (
    <div className="h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary flex flex-col">
      <AppTopNav activeTab="library" />
      <LibraryCategoryNav activeCategory="comics" />
      <main className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="relative z-10 mx-auto w-full max-w-6xl px-5 py-8 lg:px-10">
          <div className="mb-6 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => navigateBackOr(navigate, "/nav")}
              className={backButtonClass}
            >
              <BackChevronIcon className="h-4 w-4" />
              <span>{t("common:actions.back")}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadComics("refresh")}
              className="inline-flex items-center gap-2 rounded-full border border-border-default bg-surface-card px-3 py-2 text-xs font-bold uppercase tracking-wider text-text-secondary shadow-soft transition hover:bg-surface-raisedHover hover:text-text-primary"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              {t("content:comic.refreshLibrary")}
            </button>
          </div>

          <div className="mb-8">
            <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-border-default bg-surface-raised px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
              <Images className="h-3.5 w-3.5" />
              {t("content:comic.visualReading")}
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
              {t("content:comic.localComics")}
            </h1>
            <p className="mt-2 max-w-2xl text-text-muted">
              {t("content:comic.libraryDescription")}
            </p>
          </div>

          {library.data.isLoading && !library.data.hasContent ? (
            <div className="flex items-center gap-3 rounded-2xl border border-border-default bg-surface-card/95 p-4 text-sm text-text-muted shadow-soft backdrop-blur-xl">
              <Loader2 className="h-4 w-4 animate-spin text-action-primary-bg" />
              {t("content:comic.loading")}
            </div>
          ) : error && !library.data.hasContent ? (
            <div className={`${elevatedCardClass} max-w-lg p-5`}>
              <p className="text-sm font-semibold text-text-primary">
                {t("content:comic.catalogUnavailable")}
              </p>
              <p className="mt-1 text-sm text-text-muted">
                {formatMessage(error)}
              </p>
              <button
                type="button"
                onClick={() => void loadComics("retry")}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                <RefreshCw className="h-4 w-4" />
                {t("common:actions.retry")}
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-action-primary-bg">
                <Images className="h-6 w-6" />
              </div>
              <p className="text-base font-bold text-text-primary">
                {t("content:comic.emptyWeb")}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-text-muted">
                {t("content:comic.addHint")}
              </p>
            </div>
          ) : (
            <div className="space-y-9">
              <p className="text-sm font-semibold text-text-muted">
                {library.data.hasState
                  ? t("content:comic.summary", {
                      readable: formatter.formatNumber(readableCount),
                      completed: formatter.formatNumber(completedCount),
                      attention: formatter.formatNumber(
                        items.length - readableCount,
                      ),
                    })
                  : t("content:comic.itemCount", {
                      count: items.length,
                      formattedCount: formatter.formatNumber(items.length),
                    })}
              </p>
              {sections.map((section) =>
                section.items.length > 0 ? (
                  <section key={section.state}>
                    <div className="mb-4 flex items-end justify-between gap-3">
                      <div>
                        <h2 className="text-lg font-bold text-text-primary">
                          {t(
                            section.state === "unknown"
                              ? "content:comic.title"
                              : SECTION_MESSAGE_KEYS[section.state],
                          )}
                        </h2>
                        <p className="text-xs text-text-muted">
                          {t("content:comic.itemCount", {
                            count: section.items.length,
                            formattedCount: formatter.formatNumber(
                              section.items.length,
                            ),
                          })}
                        </p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                      {section.items.map((item, index) => {
                        const id = getComicItemId(item, index);
                        const title = item.title || t("content:comic.untitled");
                        const state = deriveVisualReadingCardState(item);
                        const problemReason =
                          getVisualReadingProblemReason(item);
                        const problemText = problemReason
                          ? t(PROBLEM_MESSAGE_KEYS[problemReason])
                          : null;
                        const progress = getVisualReadingProgressInfo(item);
                        const progressLabel = progress
                          ? t("content:comic.pagePosition", {
                              page: formatter.formatNumber(progress.index + 1),
                              total: formatter.formatNumber(progress.pageCount),
                            })
                          : null;
                        const coverUrl = resolveCoverImageUrl(
                          item.thumbnail_url,
                        );
                        const lastRead = formatLastRead(
                          item.progress?.updated_at,
                          formatter,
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
                              {item.progressKnown || state === "unreadable" ? (
                                <div className="absolute start-2 top-2 rounded-full border border-border-default bg-surface-card/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-primary">
                                  {t(STATE_MESSAGE_KEYS[state])}
                                </div>
                              ) : null}
                              <div className="absolute end-2 top-2 rounded-full border border-border-default bg-surface-card/90 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-muted">
                                {item.format ||
                                  t("content:comic.defaultFormat")}
                              </div>
                              {item.page_count && item.page_count > 0 ? (
                                <div className="absolute inset-x-3 bottom-3 flex justify-end text-text-inverse">
                                  <span className="rounded-full bg-action-primary-bg/35 px-2 py-1 text-[10px] font-semibold backdrop-blur-sm">
                                    {t("content:comic.pageCount", {
                                      count: item.page_count,
                                      formattedCount: formatter.formatNumber(
                                        item.page_count,
                                      ),
                                    })}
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
                                  progressLabel ||
                                  t("content:comic.formatDescription", {
                                    format: (
                                      item.format ||
                                      t("content:comic.defaultFormat")
                                    ).toUpperCase(),
                                  })}
                              </p>
                              {lastRead ? (
                                <p className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                                  {t("content:comic.lastReadAt", {
                                    date: lastRead,
                                  })}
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
                                  {t(
                                    !item.progressKnown
                                      ? "common:actions.continue"
                                      : state === "completed"
                                        ? "content:comic.actions.reread"
                                        : state === "continue"
                                          ? "content:comic.actions.resume"
                                          : "content:comic.actions.start",
                                  )}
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
                            className="group text-start"
                          >
                            {content}
                          </button>
                        ) : (
                          <div key={id} className="group text-start opacity-90">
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
