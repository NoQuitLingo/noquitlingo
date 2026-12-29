import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Images,
  RefreshCw,
  ScanText,
  Trash2,
} from "lucide-react";
import {
  useClientCapabilities,
  useContinuingClientOffer,
} from "@noquitlingo/shared/client-policy";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  assertReadRefreshSucceeded,
  buildLibraryCatalogCollectionOptions,
  deriveVisualReadingCardState,
  getVisualReadingProblemReason,
  getVisualReadingProgressInfo,
  libraryCatalogItemMatchesCollection,
  matchesLibraryCatalogSearch,
  sortVisualReadingItems,
  supportsLibraryCollectionOrganizer,
  useCacheAdmission,
  useComicLibraryReadModel,
  useLibraryCollectionsReadModel,
  useLibraryEntryRemoval,
  type VisualReadingProblemReason,
} from "@noquitlingo/shared";

import { refreshVisualReadingIndex } from "../../api/comic";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useDeviceComicBatch } from "./deviceComicBatch";
import { useComicOcrProvider } from "../../utils/deviceComicOcr";
import {
  ComicBatchOcrDialog,
  DeviceComicBatchOcrDialog,
} from "./ComicBatchOcrDialog";
import { LibraryCollectionFilter } from "../../components/library/LibraryCollectionFilter";
import { CoverRevealPlaceholder } from "../../components/ui/CoverRevealPlaceholder";
import { LibraryEntryRemovalDialog } from "../../components/library/LibraryEntryRemovalDialog";
import {
  LibraryCoverMenu,
  type LibraryCoverMenuAction,
} from "../../components/library/LibraryCoverMenu";
import { LibraryHubEmptyState } from "../../components/library/LibraryHubEmptyState";
import {
  LibraryHubContent,
  LibraryHubSearchInput,
  LibraryHubShell,
  LibraryHubToolbar,
} from "../../components/library/LibraryHubShell";
import { libraryPortraitGridClass } from "../../components/library/libraryHubStyles";
import { trackEvent } from "../../utils/analyticsTracker";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import {
  CoverArtwork,
  elevatedCardClass,
  withTone,
} from "../navDashboard/coverCard";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { libraryActivity } from "@noquitlingo/shared/current-activity";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { authFetch } from "../../api/auth";
import { authService } from "@noquitlingo/api";
import { useToast } from "../../components/ui/Toast";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { LibraryCollectionOrganizer } from "../sourceLibrary/LibraryCollectionOrganizer";
import {
  useOptionalWebContentUploads,
  WebContentUploadPickerButton,
} from "../../features/content-upload/ContentUploadExperience";

type LibraryComic = ReturnType<
  typeof useComicLibraryReadModel
>["data"]["items"][number];
const getComicItemId = (item: LibraryComic, index: number) =>
  String(item.id || `comic-${index}`).trim();

const COMIC_COLLECTION_SOURCE_ID = "builtin:visual-reading:local";
const COMIC_COVER_HOVER_LIFT_CLASS =
  "duration-300 motion-safe:group-hover:-translate-y-1 motion-reduce:transition-none";

const PROBLEM_MESSAGE_KEYS: Record<VisualReadingProblemReason, MessageKey> = {
  missing_file: "content:comic.problems.missingFile",
  no_readable_pages: "content:comic.problems.noReadablePages",
  unsupported_format: "content:comic.problems.unsupportedFormat",
  unreadable_archive: "content:comic.problems.unreadableArchive",
  generic_unreadable: "content:comic.problems.genericUnreadable",
  empty_archive: "content:comic.problems.emptyArchive",
};

export default function ComicLibraryView() {
  const { formatMessage, formatter, t, locale } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useToast();
  const desktop = useOptionalDesktopRuntime();
  const { scope, epoch } = useCacheAdmission(getWebClientCache());
  const connected =
    desktop?.isDesktop &&
    !desktop.loading &&
    (desktop.desktopRuntimeMode === "cloud" ||
      desktop.desktopRuntimeMode === "self-hosted");
  const ocr = useClientCapabilities(Boolean(scope && connected))?.features.ocr;
  const deviceOcr = useComicOcrProvider(scope) === "device";
  const batch = useDeviceComicBatch(deviceOcr ? scope : null);
  const canOcrComic = deviceOcr
    ? Boolean(
        scope && window.noQuitLingoDesktop?.comicOcr && ocr?.state !== "locked",
      )
    : ocr?.state === "available" && ocr.comic_item_jobs === true;
  const [ocrItem, setOcrItem] = useState<{
    id: string;
    title: string;
    scope: string;
    deviceOcr: boolean;
    epoch: number;
  } | null>(null);
  const keepOcrDialog = useContinuingClientOffer(
    canOcrComic,
    connected && ocrItem ? ocrItem.id : null,
  );
  const removal = useLibraryEntryRemoval({
    cache: getWebClientCache(),
    onRemoved: (target) => {
      addToast(
        t("content:libraryRemoval.success", { title: target.title }),
        "success",
      );
    },
    onFailure: (error) => {
      reportWebActionFailure(error, { operation: "comic.library.remove" });
    },
  });
  const uploads = useOptionalWebContentUploads();
  const openComicPicker = uploads
    ? () => uploads.openFilePicker("comic")
    : undefined;
  const library = useComicLibraryReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    locale,
    queryClient: getWebClientReadQueryClient(),
  });
  const collections = useLibraryCollectionsReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    locale,
    sourceId: COMIC_COLLECTION_SOURCE_ID,
    queryClient: getWebClientReadQueryClient(),
  });
  const { items, isRefreshing: loading } = library.data;
  const running = canOcrComic && batch?.status === "running" ? batch : null;
  const scanningItem =
    running &&
    items.find(
      (item, index) =>
        `comic:${getComicItemId(item, index)}:0` === running.sourceId,
    );
  const activeCollectionKey = searchParams.get("collection")?.trim() || null;
  const [librarySearchQuery, setLibrarySearchQuery] = useState("");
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
  const collectionSource = collections.data.source;
  const refreshCollections = collections.actions.refresh;
  const collectionOptions = useMemo(
    () => buildLibraryCatalogCollectionOptions(collectionSource),
    [collectionSource],
  );
  const activeCollection = activeCollectionKey
    ? (collectionOptions.find(
        (collection) => collection.key === activeCollectionKey,
      ) ?? null)
    : null;
  const searchNoun = t("sources:library.searchNouns.visualReading");
  const organizerSource =
    collectionSource &&
    supportsLibraryCollectionOrganizer(collectionSource) &&
    (collectionSource.item_count ?? collectionSource.items.length) > 0
      ? collectionSource
      : null;
  const setActiveCollection = useCallback(
    (collectionKey: string | null) => {
      const next = new URLSearchParams(searchParams);
      if (collectionKey) next.set("collection", collectionKey);
      else next.delete("collection");
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );
  useEffect(
    () => () => {
      refreshFlight.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!activeCollectionKey || !collections.data.hasDirectory) return;
    if (
      !collectionOptions.some(
        (collection) => collection.key === activeCollectionKey,
      )
    )
      setActiveCollection(null);
  }, [
    activeCollectionKey,
    collectionOptions,
    collections.data.hasDirectory,
    setActiveCollection,
  ]);

  const handleCollectionsApplied = useCallback(
    async (message: string) => {
      setLibrarySearchQuery("");
      setActiveCollection(null);
      await refreshCollections();
      addToast(message, "success");
    },
    [addToast, refreshCollections, setActiveCollection],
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
        if (isCurrent())
          assertReadRefreshSucceeded(
            await Promise.all([refresh(), refreshCollections()]),
          );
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
    [addToast, library.data.hasContent, refresh, refreshCollections, t],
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
  const collectionFilteredItems = useMemo(
    () =>
      activeCollection
        ? sortedItems.filter((item) =>
            libraryCatalogItemMatchesCollection(item.id, activeCollection),
          )
        : sortedItems,
    [activeCollection, sortedItems],
  );
  const visibleItems = useMemo(
    () =>
      collectionFilteredItems.filter((item) =>
        matchesLibraryCatalogSearch({
          fields: [item.title, item.format],
          locale,
          query: librarySearchQuery,
        }),
      ),
    [collectionFilteredItems, librarySearchQuery, locale],
  );
  const activeItemCount = activeCollection?.count ?? items.length;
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
      visibleComicCount: visibleItems.length,
      collectionKey: activeCollection?.key,
      collectionTitle: activeCollection?.label,
      query: librarySearchQuery.trim() || undefined,
      readableCount,
      completedCount,
      sections: sections.map((section) => ({
        state: section.state,
        count: section.items.length,
      })),
      comics: visibleItems.slice(0, 12).map((item, index) => ({
        id: getComicItemId(item, index),
        title: item.title,
        state: deriveVisualReadingCardState(item),
        pageCount: item.page_count,
        progressPercent: getVisualReadingProgressInfo(item)?.percent,
      })),
    },
  });

  const showEmptyComics =
    library.data.hasContent &&
    items.length === 0 &&
    !activeCollectionKey &&
    !librarySearchQuery.trim();
  const summaryLabel = t("content:comic.itemCount", {
    count: activeItemCount,
    formattedCount: formatter.formatNumber(activeItemCount),
  });

  return (
    <LibraryHubShell activeCategory="comics">
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
        <LibraryHubContent
          title={t("content:comic.title")}
          className="pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-12"
        >
          {!showEmptyComics ? (
            <>
              <LibraryHubToolbar
                summary={
                  library.data.isLoading && !library.data.hasContent ? (
                    <span
                      aria-hidden="true"
                      className="block h-4 w-52 rounded-full bg-surface-raised motion-safe:animate-pulse"
                    />
                  ) : (
                    <p className="text-sm font-semibold text-text-secondary">
                      {summaryLabel}
                    </p>
                  )
                }
                search={
                  items.length > 0 || loading ? (
                    <LibraryHubSearchInput
                      ariaLabel={t("sources:library.search.label", {
                        noun: searchNoun,
                      })}
                      clearLabel={t("sources:library.actions.clearSearch")}
                      clearTitle={t("sources:library.actions.clearSearchTitle")}
                      onChange={setLibrarySearchQuery}
                      placeholder={t("sources:library.search.placeholder", {
                        noun: searchNoun,
                      })}
                      value={librarySearchQuery}
                    />
                  ) : undefined
                }
                actions={
                  <>
                    {running && scanningItem && scope && (
                      <button
                        type="button"
                        title={scanningItem.title}
                        className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full border border-border-default bg-surface-card px-3 text-sm font-medium tabular-nums text-text-primary hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50"
                        onClick={() =>
                          setOcrItem({
                            id: running.sourceId.slice("comic:".length, -2),
                            title:
                              scanningItem.title ||
                              t("content:comic.defaultFormat"),
                            scope,
                            epoch,
                            deviceOcr: true,
                          })
                        }
                      >
                        <ScanText aria-hidden="true" className="h-4 w-4" />
                        {running.total
                          ? t("content:comic.ocrProgress", {
                              progress: formatter.formatNumber(
                                (running.ready +
                                  running.noText +
                                  running.failed) /
                                  running.total,
                                { style: "percent", maximumFractionDigits: 0 },
                              ),
                            })
                          : t("content:comic.ocrWorking")}
                      </button>
                    )}
                    {openComicPicker ? (
                      <WebContentUploadPickerButton
                        variant="primary"
                        onClick={openComicPicker}
                      />
                    ) : null}
                    <button
                      type="button"
                      aria-label={t("content:comic.refreshLibrary")}
                      title={t("content:comic.refreshLibrary")}
                      onClick={() => void loadComics("refresh")}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-muted shadow-soft transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                    </button>
                  </>
                }
              />

              <LibraryCollectionFilter
                action={
                  organizerSource ? (
                    <LibraryCollectionOrganizer
                      source={organizerSource}
                      onApplied={handleCollectionsApplied}
                    />
                  ) : undefined
                }
                activeCollectionKey={activeCollectionKey}
                itemCount={library.data.hasContent ? items.length : null}
                onSelect={setActiveCollection}
                options={collectionOptions}
              />
            </>
          ) : null}

          {library.data.isLoading && !library.data.hasContent ? (
            <div
              role="status"
              aria-label={t("content:comic.loading")}
              className={libraryPortraitGridClass}
            >
              {Array.from({ length: 10 }, (_, index) => (
                <div key={index}>
                  <div className="relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-surface-raised">
                    <CoverRevealPlaceholder />
                  </div>
                  <div className="mt-3 h-4 rounded bg-surface-raised motion-safe:animate-pulse" />
                  <div className="mt-2 h-3 w-2/3 rounded bg-surface-raised motion-safe:animate-pulse" />
                </div>
              ))}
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
          ) : showEmptyComics ? (
            <LibraryHubEmptyState
              icon={Images}
              title={t("content:comic.empty")}
              message={t("sources:uploads.destination.formats")}
              addAction={
                openComicPicker
                  ? {
                      label: t("sources:uploads.actions.chooseFiles"),
                      onClick: openComicPicker,
                    }
                  : undefined
              }
            />
          ) : visibleItems.length === 0 ? (
            <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-action-primary-bg">
                <Images className="h-6 w-6" />
              </div>
              <p className="text-base font-bold text-text-primary">
                {t("sources:library.search.noneTitle", { noun: searchNoun })}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-text-muted">
                {t("sources:library.search.noneMessage")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setLibrarySearchQuery("");
                  setActiveCollection(null);
                }}
                className="mt-4 inline-flex min-h-10 items-center rounded-full border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-surface-raisedHover"
              >
                {t("sources:library.actions.showAll")}
              </button>
            </div>
          ) : (
            <div className={libraryPortraitGridClass}>
              {visibleItems.map((item, index) => {
                const id = getComicItemId(item, index);
                const title = item.title || t("content:comic.untitled");
                const state = deriveVisualReadingCardState(item);
                const problemReason = getVisualReadingProblemReason(item);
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
                const coverUrl = resolveCoverImageUrl(item.thumbnail_url);
                const canOpen = state !== "unreadable";
                const itemId =
                  typeof item.id === "string" && item.id.trim()
                    ? item.id
                    : undefined;
                const coverActions: LibraryCoverMenuAction[] = [];
                if (itemId) {
                  if (canOcrComic && scope && canOpen) {
                    coverActions.push({
                      id: "ocr",
                      label: deviceOcr
                        ? t("content:comic.device.book")
                        : t("content:comic.startOcr", { title }),
                      tooltip: t(
                        deviceOcr
                          ? "content:comic.device.book"
                          : "content:comic.ocrWholeComic",
                      ),
                      icon: <ScanText className="size-4" aria-hidden="true" />,
                      onSelect: () =>
                        setOcrItem({ id, title, scope, epoch, deviceOcr }),
                    });
                  }
                  coverActions.push({
                    id: "remove",
                    label: t("content:libraryRemoval.a11y", { title }),
                    tooltip: t("content:libraryRemoval.action"),
                    icon: <Trash2 className="size-4" aria-hidden="true" />,
                    destructive: true,
                    onSelect: () =>
                      removal.actions.request({ kind: "comic", itemId, title }),
                  });
                }
                const content = (
                  <>
                    <div
                      className={`cover-reveal-boundary relative aspect-[2/3] w-full shrink-0 overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${withTone(index)} shadow-soft transition-all group-hover:shadow-card ${COMIC_COVER_HOVER_LIFT_CLASS}`}
                    >
                      {coverUrl ? (
                        <CoverArtwork
                          src={coverUrl}
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      ) : (
                        <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-surface-card-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-surface-card-rgb)/0.32),transparent_42%)]" />
                      )}
                      <CoverRevealPlaceholder />
                      <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/30 via-transparent to-surface-raised/35" />
                      {problemText ? (
                        <span
                          title={problemText}
                          className="absolute start-2 top-2 z-10 inline-flex max-w-[calc(100%-3.5rem)] items-center gap-1 rounded-full border border-status-warning-fg/55 bg-status-warning-fg px-2 py-1 text-[9px] font-black uppercase tracking-wide text-text-inverse shadow-soft"
                        >
                          <AlertTriangle
                            className="h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">{problemText}</span>
                        </span>
                      ) : (
                        <div className="absolute start-2 top-2 rounded-full border border-border-default bg-surface-card/90 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-muted">
                          {item.format || t("content:comic.defaultFormat")}
                        </div>
                      )}
                      {item.page_count && item.page_count > 0 ? (
                        <div className="absolute inset-x-3 bottom-3 flex justify-end text-text-inverse">
                          <span className="rounded-full bg-action-primary-bg/35 px-2 py-1 text-[10px] font-semibold backdrop-blur-sm">
                            {progressLabel ||
                              t("content:comic.pageCount", {
                                count: item.page_count,
                                formattedCount: formatter.formatNumber(
                                  item.page_count,
                                ),
                              })}
                          </span>
                        </div>
                      ) : null}
                    </div>
                    <div className="mt-3 h-10 w-full">
                      <p className="line-clamp-2 text-xs font-bold leading-snug text-text-primary sm:text-sm">
                        {title}
                      </p>
                    </div>
                  </>
                );

                return (
                  <article
                    key={id}
                    className="group relative flex h-full flex-col text-start"
                  >
                    {canOpen ? (
                      <button
                        type="button"
                        onClick={() => openComic(item, index)}
                        className="flex w-full flex-1 flex-col text-start"
                      >
                        {content}
                      </button>
                    ) : (
                      <div className="flex w-full flex-1 flex-col text-start opacity-90">
                        {content}
                      </div>
                    )}
                    {coverActions.length ? (
                      <LibraryCoverMenu
                        label={t("sources:library.bookOverlay.options", {
                          title,
                        })}
                        actions={coverActions}
                        className={`transition-transform ${COMIC_COVER_HOVER_LIFT_CLASS}`}
                      />
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </LibraryHubContent>
      </div>
      <LibraryEntryRemovalDialog removal={removal} />
      {keepOcrDialog &&
      ocrItem &&
      ocrItem.scope === scope &&
      ocrItem.deviceOcr === deviceOcr &&
      ocrItem.epoch === epoch ? (
        deviceOcr ? (
          <DeviceComicBatchOcrDialog
            key={ocrItem.id}
            scope={ocrItem.scope}
            sourceId={`comic:${ocrItem.id}:0`}
            title={ocrItem.title}
            onClose={() => setOcrItem(null)}
          />
        ) : (
          <ComicBatchOcrDialog
            key={ocrItem.id}
            canSubmit={canOcrComic}
            sourceId={`comic:${ocrItem.id}:0`}
            title={ocrItem.title}
            onClose={() => setOcrItem(null)}
          />
        )
      ) : null}
    </LibraryHubShell>
  );
}
