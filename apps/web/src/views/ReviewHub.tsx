import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { BookOpen, Headphones, X, Loader2, RefreshCw } from "lucide-react";
import {
  authService,
  type ReviewWorkspaceEntry,
  type ReviewWorkspaceUnit,
} from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  parseReviewBrowseLocation,
  reviewBrowseHref,
  reviewChapterParams,
  reviewPodcastParams,
  resolveReviewWorkspaceTask,
  useReviewBrowseReadModel,
  type ReviewBrowseLocation,
  useCacheAdmission,
} from "@noquitlingo/shared";
import AppTopNav from "../components/layout/AppTopNav";
import { useOptionalDesktopRuntime } from "../context/DesktopRuntimeContext";
import { useDetailedActivitySource } from "../currentActivity/useDetailedActivitySource";
import { useOptionalToast } from "../components/ui/Toast";
import { getWebClientCache } from "../lib/webClientCache";
import { reportWebActionFailure } from "../utils/actionFailureReporting";
import {
  flushPendingPodcastClipUploads,
  getActivePodcastClipUpload,
  listPendingPodcastClipUploads,
  subscribePendingPodcastClipUploads,
} from "../utils/podcastClipUploadQueue";
import { isMessageDescriptor, type MessageDescriptor } from "@noquitlingo/i18n";

export function ReviewWorkspaceLoading() {
  const { t } = useI18n();
  return (
    <div className="flex justify-center p-8">
      <Loader2
        className="h-6 w-6 animate-spin"
        aria-label={t("common:status.loading")}
      />
    </div>
  );
}
export function ReviewWorkspaceError({
  message,
  onRetry,
}: {
  message: string | MessageDescriptor;
  onRetry: () => void;
}) {
  const { t, formatMessage } = useI18n();
  return (
    <div
      role="alert"
      className="rounded-lg border border-border-default p-4 text-sm"
    >
      <p>{isMessageDescriptor(message) ? formatMessage(message) : message}</p>
      <button className={browseButton} onClick={onRetry}>
        {t("common:actions.retry")}
      </button>
    </div>
  );
}
import {
  ReviewBrowseToolbar,
  ReviewSourceCard,
  ReviewBookGroup,
  ReviewUnitCard,
  BrowseMore,
  browseButton,
} from "./reviewWorkspace/ReviewBrowseParts";
import { ReviewSourceRail } from "./reviewWorkspace/ReviewSourceRail";
import type { ReviewWorkspaceInputData } from "./reviewWorkspace/workspaceData";

const noticedPodcastClipSyncs = new WeakSet<object>();

function PodcastUploadStatus() {
  const { t, formatter } = useI18n();
  const toast = useOptionalToast();
  const sync = useSyncExternalStore(
    subscribePendingPodcastClipUploads,
    getActivePodcastClipUpload,
  );
  const uploading = sync?.uploading ? sync.promise : null;
  const [pending, setPending] = useState(0);
  useEffect(() => {
    if (!uploading || !toast || noticedPodcastClipSyncs.has(uploading)) return;
    let id: number | undefined;
    const frame = requestAnimationFrame(() => {
      if (noticedPodcastClipSyncs.has(uploading)) return;
      noticedPodcastClipSyncs.add(uploading);
      id = toast.addToast(
        t("learning:reviewHub.podcast.uploading"),
        "info",
        3000,
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      if (id !== undefined) toast.dismissToast(id);
    };
  }, [toast, t, uploading]);
  useEffect(() => {
    if (sync) {
      setPending(0);
      return;
    }
    let current = true;
    const admitted = authService.captureRuntimeGuard();
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      setPending(0);
      if (!authService.getSessionScope()) return;
      void listPendingPodcastClipUploads()
        .then((items) => {
          if (current && admitted() && request === generation)
            setPending(items.length);
        })
        .catch(() => undefined);
    };
    const unsubscribe = subscribePendingPodcastClipUploads(refresh);
    refresh();
    return () => {
      current = false;
      unsubscribe();
    };
  }, [sync]);
  if (sync || !pending) return null;
  return (
    <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-border-default bg-surface-card p-3 text-sm">
      <span>
        {t("learning:reviewHub.podcast.pendingSync", {
          count: pending,
          formattedCount: formatter.formatNumber(pending),
        })}
      </span>
      <button
        type="button"
        className={browseButton}
        onClick={() => {
          const admitted = authService.captureRuntimeGuard();
          if (!authService.getSessionScope()) return;
          void flushPendingPodcastClipUploads().catch((error) => {
            if (admitted())
              reportWebActionFailure(error, {
                operation: "podcast.clips.sync.retry",
              });
          });
        }}
      >
        {t("podcast:clip.retrySync")}
      </button>
    </div>
  );
}

interface BrowseCheckpoint {
  scroll: number;
  sidebar: number;
  sourceInitial?: string;
  expanded: string[];
  anchor?: { id: string; offset: number };
  sourceAnchor?: { id: string; offset: number };
  focus?: string;
}
function readBrowseCheckpoint(key: string): BrowseCheckpoint | null {
  try {
    return JSON.parse(
      sessionStorage.getItem(key) ?? "null",
    ) as BrowseCheckpoint | null;
  } catch {
    return null;
  }
}
function reviewReturnHref(value: ReviewBrowseLocation) {
  return `${reviewBrowseHref(value)}&restore=1`;
}
function checkpointSourceInitial(checkpoint: BrowseCheckpoint | null) {
  const initial = checkpoint?.sourceInitial;
  return typeof initial === "string" && /^[A-Z#]$/.test(initial)
    ? initial
    : undefined;
}
function checkpointExpanded(checkpoint: BrowseCheckpoint | null): string[] {
  return Array.isArray(checkpoint?.expanded)
    ? checkpoint.expanded.slice(0, 100)
    : [];
}
function visibleAnchor(root: HTMLElement | null, attribute: string) {
  if (!root) return undefined;
  const top = root.getBoundingClientRect().top;
  const element = [
    ...root.querySelectorAll<HTMLElement>(`[${attribute}]`),
  ].find((row) => row.getBoundingClientRect().bottom > top);
  return element
    ? {
        id: element.getAttribute(attribute)!,
        offset: element.getBoundingClientRect().top - top,
      }
    : undefined;
}
function anchorElement(root: HTMLElement, attribute: string, id?: string) {
  return id
    ? [...root.querySelectorAll<HTMLElement>(`[${attribute}]`)].find(
        (row) => row.getAttribute(attribute) === id,
      )
    : undefined;
}
export default function ReviewHub(props: {
  initialData?: ReviewWorkspaceInputData;
  showTopNav?: boolean;
}) {
  const admission = useCacheAdmission(getWebClientCache());
  return (
    <ScopedReviewHub
      key={JSON.stringify([admission.scope, admission.epoch])}
      {...props}
    />
  );
}
function ScopedReviewHub({
  showTopNav = true,
}: {
  initialData?: ReviewWorkspaceInputData;
  showTopNav?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useI18n();
  const toast = useOptionalToast();
  const cache = getWebClientCache();
  const runtime = useOptionalDesktopRuntime();
  const localOnly = runtime?.desktopRuntimeMode === "local-only";
  const localClips = useReviewBrowseReadModel({
    cache,
    view: "sources",
    scope: { category: "podcast" },
    enabled: localOnly,
  });
  const podcastBrowseAvailable =
    !localOnly ||
    (localClips.data.availability !== "restricted" &&
      localClips.data.items.length > 0);
  const locationValue = useMemo(
    () => parseReviewBrowseLocation(new URLSearchParams(location.search)),
    [location.search],
  );
  const value =
    !podcastBrowseAvailable && locationValue.category === "podcast"
      ? { ...locationValue, category: "reading" as const, source: undefined }
      : locationValue;
  const localPodcastBrowse = localOnly && value.category === "podcast";
  const searchScope = JSON.stringify([value.category, value.source]);
  const [contentSearch, setContentSearch] = useState({
    scope: searchScope,
    query: value.query,
  });
  const query =
    contentSearch.scope === searchScope ? contentSearch.query : value.query;
  useEffect(() => {
    const timer = setTimeout(
      () => setContentSearch({ scope: searchScope, query: value.query }),
      180,
    );
    return () => clearTimeout(timer);
  }, [searchScope, value.query]);
  const scope = useMemo(
    () => ({
      category: value.category,
      source_id: value.source,
      query,
    }),
    [value.category, value.source, query],
  );
  const checkpointKey = `review:browse:${cache.getAdmission().scope}:${reviewBrowseHref(value)}`;
  const returning = new URLSearchParams(location.search).get("restore") === "1";
  // Only a Review return should reopen a saved filter on the first read.
  const [sourceIndex, setSourceIndex] = useState<{
    category: ReviewBrowseLocation["category"];
    initial?: string;
  }>(() => ({
    category: value.category,
    initial: checkpointSourceInitial(
      returning ? readBrowseCheckpoint(checkpointKey) : null,
    ),
  }));
  const sourceInitial =
    sourceIndex.category === value.category ? sourceIndex.initial : undefined;
  const directory = useReviewBrowseReadModel({
    cache,
    view: "sources",
    scope: { category: value.category },
  });
  // A complete directory can answer a letter locally. Partial windows need
  // their own scoped read so a letter can reach sources beyond the first page.
  const needsIndexedSources =
    sourceInitial !== undefined && directory.data.coverage !== "complete";
  const indexedSources = useReviewBrowseReadModel({
    cache,
    view: "sources",
    scope: { category: value.category, initial: sourceInitial },
    enabled: needsIndexedSources,
  });
  const sources = needsIndexedSources ? indexedSources : directory;
  const sourceItems =
    sourceInitial && !needsIndexedSources
      ? sources.data.items.filter(
          (source) => source.index_initial === sourceInitial,
        )
      : sources.data.items;
  const sourcesAdmitted = sources.data.value !== undefined;
  const initialCounts = Object.entries(directory.data.initials);
  const availableSourceInitials = initialCounts.length
    ? initialCounts.filter(([, count]) => count > 0).map(([letter]) => letter)
    : directory.data.hasMore
      ? undefined // Unknown initials on an older, paginated server.
      : directory.data.items.map((source) => source.index_initial);
  const grouped = value.category === "reading" || runtime?.isDesktop === true;
  const units = useReviewBrowseReadModel({
    cache,
    view: "units",
    scope,
    enabled: !grouped,
  });
  const books = useReviewBrowseReadModel({
    cache,
    view: "books",
    scope,
    enabled: grouped,
  });
  const browse = grouped ? books : units;
  const editingQuery = query !== value.query;
  const unitsAdmitted = !editingQuery && browse.data.value !== undefined;
  const unitsPending =
    editingQuery ||
    (!browse.data.value && (browse.data.isLoading || browse.data.isRefreshing));
  const unitRows = units.data.value?.items;
  const bookRows = books.data.value?.items;
  const [lastBrowse, setLastBrowse] = useState<{
    selection: string;
    scope: typeof scope;
    units: typeof unitRows;
    books: typeof bookRows;
  } | null>(null);
  // Retain display only, never the authority to navigate or start Review.
  const retained =
    unitsPending &&
    browse.data.availability !== "restricted" &&
    lastBrowse?.selection === searchScope
      ? lastBrowse
      : null;
  const visibleUnits =
    (retained ? retained.units : editingQuery ? null : unitRows) ?? [];
  const visibleBooks =
    (retained ? retained.books : editingQuery ? null : bookRows) ?? [];
  useLayoutEffect(() => {
    if (unitsAdmitted) {
      setLastBrowse({
        selection: searchScope,
        scope,
        units: unitRows,
        books: bookRows,
      });
    } else if (browse.data.availability === "restricted" || !unitsPending) {
      setLastBrowse(null);
    }
  }, [
    searchScope,
    scope,
    unitRows,
    bookRows,
    browse.data.availability,
    unitsAdmitted,
    unitsPending,
  ]);
  const confirmedEmpty =
    unitsAdmitted &&
    browse.data.coverage === "complete" &&
    !browse.data.hasMore &&
    browse.data.items.length === 0;
  const hasFilters = Boolean(value.source || value.query || value.initial);
  const retainedEmptyPodcastError =
    value.category === "podcast" && confirmedEmpty ? browse.data.error : null;
  const notifyRetainedRefreshFailure = useEffectEvent(() => {
    toast?.addToast(t("learning:reviewHub.listLoadFailed"), "info");
  });
  useEffect(() => {
    // Background refreshes do not pass through refreshUnits. Report the failed
    // read without replacing a confirmed empty result with a blocking error.
    if (retainedEmptyPodcastError) notifyRetainedRefreshFailure();
  }, [retainedEmptyPodcastError]);
  const [busy, setBusy] = useState(false);
  const unitsRefresh = useRef<object | null>(null);
  const reviewFlight = useRef<object | null>(null);
  useLayoutEffect(() => {
    setBusy(false);
    return () => {
      unitsRefresh.current = null;
      reviewFlight.current = null;
    };
  }, [scope, value.query]);
  const refreshUnits = async () => {
    if (unitsRefresh.current) return;
    const attempt = {};
    unitsRefresh.current = attempt;
    const current = authService.captureLocalAdmissionGuard();
    const notifyFailure = () => {
      if (current() && unitsRefresh.current === attempt)
        toast?.addToast(t("learning:reviewHub.listLoadFailed"), "info");
    };
    try {
      const result = await browse.actions.refresh();
      if (result.error && result.data?.data !== undefined) notifyFailure();
    } catch {
      if (browse.data.value) notifyFailure();
    } finally {
      if (unitsRefresh.current === attempt) unitsRefresh.current = null;
    }
  };
  const [chooser, setChooser] = useState(false);
  const [expanded, setExpanded] = useState(() =>
    checkpointExpanded(returning ? readBrowseCheckpoint(checkpointKey) : null),
  );
  const toggleExpanded = (id: string) => {
    releaseRestoration();
    setExpanded((ids) =>
      ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
    );
  };
  const main = useRef<HTMLElement>(null);
  const sidebar = useRef<HTMLDivElement>(null);
  const restoring = useRef<BrowseCheckpoint | null>(null);
  const densityCheckpoint = useRef<string | null>(null);
  const densityTarget = useRef<string | null>(null);
  const releaseRestoration = () => {
    restoring.current = null;
    densityTarget.current = null;
    densityCheckpoint.current = null;
  };
  const chooseSourceInitial = (initial?: string) => {
    releaseRestoration();
    if (sidebar.current) sidebar.current.scrollTop = 0;
    setSourceIndex({ category: value.category, initial });
  };
  const scrollIntent = {
    onWheel: releaseRestoration,
    onTouchMove: releaseRestoration,
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.target === event.currentTarget) releaseRestoration();
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      )
        releaseRestoration();
    },
  };
  const focus = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    // Arm once for the location transition, not again when a page arrives.
    const saved =
      returning || densityTarget.current === checkpointKey
        ? readBrowseCheckpoint(checkpointKey)
        : null;
    densityTarget.current = null;
    restoring.current = saved;
    focus.current = saved?.focus;
    if (!saved) return;
    setExpanded(checkpointExpanded(saved));
    setSourceIndex({
      category: value.category,
      initial: checkpointSourceInitial(saved),
    });
  }, [checkpointKey, location.key, returning, value.category]);
  const save = useCallback(() => {
    if (!unitsAdmitted || restoring.current) return;
    try {
      sessionStorage.setItem(
        checkpointKey,
        JSON.stringify({
          scroll: main.current?.scrollTop ?? 0,
          sidebar: sourcesAdmitted ? (sidebar.current?.scrollTop ?? 0) : 0,
          sourceInitial,
          expanded: expanded.slice(0, 100),
          anchor: visibleAnchor(main.current, "data-review-unit"),
          sourceAnchor: sourcesAdmitted
            ? visibleAnchor(sidebar.current, "data-review-source")
            : undefined,
          focus: focus.current,
        }),
      );
    } catch {
      /* Storage can be disabled. */
    }
  }, [checkpointKey, expanded, sourceInitial, sourcesAdmitted, unitsAdmitted]);
  useEffect(() => {
    const target = restoring.current;
    if (!unitsAdmitted || !target || !main.current) return;
    // A cached page can render before the saved disclosure state commits.
    // Do not consume the checkpoint until the chapters can mount.
    if (
      checkpointExpanded(target).some((id) => !expanded.includes(id)) ||
      sourceInitial !== checkpointSourceInitial(target)
    )
      return;
    const restoreSidebar = sidebar.current;
    if (
      restoreSidebar &&
      !sourcesAdmitted &&
      (sources.data.isLoading || sources.data.isRefreshing)
    )
      return;
    const contentAnchor = anchorElement(
      main.current,
      "data-review-unit",
      target.anchor?.id,
    );
    const sourceAnchor = restoreSidebar
      ? anchorElement(
          restoreSidebar,
          "data-review-source",
          target.sourceAnchor?.id,
        )
      : undefined;
    const enoughContent =
      (target.anchor
        ? Boolean(contentAnchor)
        : main.current.scrollHeight >=
          target.scroll + main.current.clientHeight) || !browse.data.hasMore;
    const enoughSources =
      !restoreSidebar ||
      (target.sourceAnchor
        ? Boolean(sourceAnchor)
        : restoreSidebar.scrollHeight >=
          target.sidebar + restoreSidebar.clientHeight) ||
      !sources.data.hasMore;
    if (!enoughContent && !browse.data.paginationError)
      browse.actions.loadMore();
    if (!enoughSources && !sources.data.paginationError)
      sources.actions.loadMore();
    if (enoughContent && enoughSources && !browse.data.isLoading) {
      restoring.current = null;
      main.current.scrollTop =
        contentAnchor && target.anchor
          ? main.current.scrollTop +
            contentAnchor.getBoundingClientRect().top -
            main.current.getBoundingClientRect().top -
            target.anchor.offset
          : target.scroll;
      if (restoreSidebar)
        restoreSidebar.scrollTop =
          sourceAnchor && target.sourceAnchor
            ? restoreSidebar.scrollTop +
              sourceAnchor.getBoundingClientRect().top -
              restoreSidebar.getBoundingClientRect().top -
              target.sourceAnchor.offset
            : target.sidebar;
      anchorElement(main.current, "data-review-open", target.focus)?.focus({
        preventScroll: true,
      });
    }
  }, [
    sources,
    browse,
    expanded,
    unitsAdmitted,
    sourceInitial,
    sourcesAdmitted,
  ]);
  useEffect(() => {
    if (!restoring.current) save();
  }, [expanded, save]);
  const change = (next: ReviewBrowseLocation) => {
    save();
    if (
      next.density !== value.density &&
      next.category === value.category &&
      next.source === value.source &&
      next.query === value.query
    ) {
      try {
        // A shorter card can move the original anchor fully above the viewport.
        // Keep that anchor until user scrolling establishes a new position.
        const saved =
          densityCheckpoint.current ?? sessionStorage.getItem(checkpointKey);
        if (saved) {
          densityCheckpoint.current = saved;
          const key = `review:browse:${cache.getAdmission().scope}:${reviewBrowseHref(next)}`;
          sessionStorage.setItem(key, saved);
          densityTarget.current = key;
        }
      } catch {
        /* The visible list remains usable when storage is unavailable. */
      }
    } else {
      releaseRestoration();
    }
    navigate(reviewBrowseHref(next), {
      replace: next.category === value.category && next.source === value.source,
    });
  };
  const choose = (id?: string) => {
    change({ ...value, source: id, view: "chapters" });
    setChooser(false);
  };
  const open = (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => {
    if (
      !unitsAdmitted ||
      unit.material_status === "unresolved" ||
      entry?.material_status === "unresolved"
    )
      return;
    focus.current = entry?.id ?? unit.id;
    save();
    if (value.category === "podcast") {
      if (
        entry &&
        (entry.task.kind !== "podcast_clip" ||
          typeof entry.task.item_id !== "number" ||
          !Number.isSafeInteger(entry.task.item_id) ||
          entry.task.item_id <= 0)
      )
        return;
      const params = new URLSearchParams({
        episode: String(unit.episode_id),
        returnTo: reviewReturnHref(value),
      });
      if (value.query) params.set("query", value.query);
      if (entry) params.set("clip", String(entry.task.item_id));
      navigate(`/review/podcast-clips?${params}`);
    } else
      navigate(
        `/reading?${new URLSearchParams(reviewChapterParams({ ...scope, unit_id: unit.id }, unit.id, entry?.task, entry?.id, reviewReturnHref(value)))}`,
      );
  };
  const reviewEligibilityPending =
    !unitsAdmitted || browse.data.eligibleTaskCount === undefined;
  const review = async () => {
    if (
      reviewFlight.current ||
      reviewEligibilityPending ||
      !browse.data.eligibleTaskCount
    )
      return;
    const flight = {};
    const admission = cache.getAdmission();
    const validAccount = authService.captureLocalAdmissionGuard();
    const current = () =>
      reviewFlight.current === flight &&
      cache.getAdmission() === admission &&
      validAccount();
    reviewFlight.current = flight;
    setBusy(true);
    try {
      const task = await resolveReviewWorkspaceTask(cache, scope);
      if (!current()) return;
      if (!task) {
        void refreshUnits();
        return;
      }
      save();
      if (task.kind === "podcast_clip") {
        if (
          typeof task.item_id !== "number" ||
          !Number.isSafeInteger(task.item_id) ||
          task.item_id <= 0
        )
          throw new Error("Invalid podcast clip review ID");
        navigate(
          `/review/podcast-clips?${new URLSearchParams(reviewPodcastParams(Number(task.unit_id.replace("episode:", "")), { clipId: task.item_id, query: value.query, scope, returnTo: reviewReturnHref(value) }))}`,
        );
      } else
        navigate(
          `/reading?${new URLSearchParams(reviewChapterParams(scope, task.unit_id, task, undefined, reviewReturnHref(value)))}`,
        );
    } catch (error) {
      if (current())
        toast?.addToast(t("learning:reviewHub.unavailableMessage"), "warning");
      reportWebActionFailure(error, { operation: "review.workspace.start" });
    } finally {
      if (reviewFlight.current === flight) {
        reviewFlight.current = null;
        setBusy(false);
      }
    }
  };
  useDetailedActivitySource({
    ownerId: "web:review-hub",
    domain: "review",
    activity: "choosing_review",
    title: t("learning:reviewHub.activityTitle"),
    data: {
      loading: browse.data.isLoading,
      error: Boolean(browse.data.error),
      activeMode: value.category,
    },
  });
  // The full directory count is independent of search and the loaded window.
  const singleSource =
    directory.data.totalCount === 1 && Boolean(directory.data.version);
  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      {showTopNav ? <AppTopNav activeTab="review" /> : null}
      <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 flex-col px-4 md:px-6">
        <div
          className="flex shrink-0 items-center gap-6 border-b border-border-subtle pt-5"
          role="tablist"
        >
          {(["reading", "podcast"] as const)
            .filter(
              (category) => podcastBrowseAvailable || category !== "podcast",
            )
            .map((category) => (
              <button
                role="tab"
                aria-selected={value.category === category}
                key={category}
                onClick={() => {
                  if (sourceInitial) chooseSourceInitial();
                  change({
                    ...value,
                    category,
                    source: undefined,
                    query: "",
                    view: "chapters",
                  });
                }}
                className={`flex items-center gap-2 border-b-2 px-1 pb-3 text-sm font-semibold ${value.category === category ? "border-action-primary-bg text-text-primary" : "border-transparent text-text-muted"}`}
              >
                {category === "reading" ? (
                  <BookOpen className="h-4 w-4" />
                ) : (
                  <Headphones className="h-4 w-4" />
                )}
                {t(`learning:reviewWorkspace.${category}`)}
              </button>
            ))}
        </div>
        {!singleSource ? (
          <button
            className="mt-3 self-start text-xs text-text-muted md:hidden"
            onClick={() => setChooser(true)}
          >
            {t("learning:reviewWorkspace.chooseSource")}
          </button>
        ) : null}
        <ReviewBrowseToolbar
          key={searchScope}
          value={value}
          onChange={change}
          onReview={() => void review()}
          launching={busy}
          eligibilityPending={reviewEligibilityPending}
          count={browse.data.eligibleTaskCount}
          entryCount={unitsAdmitted ? browse.data.entryCount : undefined}
        />
        <div className="flex min-h-0 flex-1 gap-5 pb-4">
          {!singleSource ? (
            <>
              {chooser ? (
                <div
                  className="fixed inset-0 z-40 bg-surface-inverse/40 md:hidden"
                  onClick={() => setChooser(false)}
                />
              ) : null}
              <aside
                className={`${chooser ? "fixed bottom-0 start-0 top-20 z-50 flex bg-surface-canvas p-3 shadow-xl" : "hidden"} w-[324px] max-w-full shrink-0 flex-col md:static md:z-auto md:flex md:w-[300px] md:bg-transparent md:p-0 md:shadow-none`}
                aria-label={t("learning:reviewWorkspace.chooseSource")}
              >
                {chooser ? (
                  <button
                    onClick={() => setChooser(false)}
                    aria-label={t("common:actions.close")}
                    className="mb-3 self-end md:hidden"
                  >
                    <X className="h-5 w-5" />
                  </button>
                ) : null}
                <div className="flex min-h-0 flex-1">
                  <ReviewSourceRail
                    key={value.category}
                    selected={sourceInitial}
                    available={availableSourceInitials}
                    onSelect={chooseSourceInitial}
                  />
                  <div
                    ref={sidebar}
                    onScroll={save}
                    {...scrollIntent}
                    aria-busy={
                      !sourcesAdmitted &&
                      (sources.data.isLoading || sources.data.isRefreshing)
                    }
                    className="custom-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto px-[6px] py-1 [overflow-anchor:none] [scrollbar-gutter:stable]"
                  >
                    <div className="grid grid-cols-[repeat(auto-fit,116px)] gap-[6px]">
                      {!sourceInitial ? (
                        <ReviewSourceCard
                          source={null}
                          covers={
                            localPodcastBrowse
                              ? []
                              : directory.data.items
                                  .flatMap((source) =>
                                    source.cover_url ? [source.cover_url] : [],
                                  )
                                  .slice(0, 4)
                          }
                          category={value.category}
                          selected={!value.source}
                          onSelect={() => choose()}
                        />
                      ) : null}
                      {sourceItems.map((source) => (
                        <ReviewSourceCard
                          key={source.id}
                          source={
                            localPodcastBrowse
                              ? { ...source, cover_url: null }
                              : source
                          }
                          category={value.category}
                          selected={value.source === source.id}
                          onSelect={() => choose(source.id)}
                        />
                      ))}
                    </div>
                    <BrowseMore
                      root={sidebar}
                      hasMore={
                        sources.data.hasMore && !sources.data.paginationError
                      }
                      loading={
                        sources.data.isLoading ||
                        sources.data.isRefreshing ||
                        sources.data.isLoadingMore
                      }
                      onMore={sources.actions.loadMore}
                    />
                    {sources.data.paginationError ||
                    (sources.data.error && !sources.data.items.length) ? (
                      <button
                        className={browseButton}
                        onClick={() => void sources.actions.refresh()}
                      >
                        {t("common:actions.retry")}
                      </button>
                    ) : null}
                  </div>
                </div>
              </aside>
            </>
          ) : (
            <div ref={sidebar} className="hidden" />
          )}
          <main
            ref={main}
            onScroll={save}
            {...scrollIntent}
            className="min-w-0 flex-1 overflow-y-auto pb-6 pe-1 [overflow-anchor:none]"
            aria-label={t(
              value.category === "reading"
                ? "learning:reviewWorkspace.chapters"
                : "learning:reviewWorkspace.episodes",
            )}
          >
            {value.category === "podcast" && !localOnly ? (
              <PodcastUploadStatus />
            ) : null}
            {!unitsPending &&
            browse.data.error &&
            !browse.data.items.length &&
            !confirmedEmpty ? (
              <div
                role="alert"
                className="mb-4 flex items-center gap-3 rounded-lg border border-border-default p-3 text-sm"
              >
                <span>{t("learning:reviewHub.unavailableMessage")}</span>
                <button
                  onClick={() => void refreshUnits()}
                  disabled={browse.data.isRefreshing}
                  aria-label={t("common:actions.retry")}
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            ) : null}
            {unitsPending && !retained ? (
              <Loader2
                className="mx-auto my-12 h-6 w-6 animate-spin"
                aria-label={t("common:status.loading")}
              />
            ) : null}
            {!browse.data.isLoading && confirmedEmpty ? (
              <div className="flex flex-col items-center gap-3 py-20 text-center">
                <h2 className="font-semibold">
                  {t(
                    hasFilters
                      ? "learning:reviewWorkspace.empty"
                      : "learning:reviewWorkspace.emptyTitle",
                  )}
                </h2>
                {hasFilters ? (
                  <button
                    className={browseButton}
                    type="button"
                    onClick={() => {
                      if (sourceInitial) chooseSourceInitial();
                      change({
                        ...value,
                        initial: undefined,
                        source: undefined,
                        query: "",
                        view: "chapters",
                      });
                    }}
                  >
                    {t("learning:reviewWorkspace.clearFilters")}
                  </button>
                ) : (
                  <>
                    <p className="text-sm text-text-muted">
                      {t(
                        value.category === "podcast"
                          ? "learning:reviewWorkspace.emptyPodcast"
                          : "learning:reviewWorkspace.emptyReading",
                      )}
                    </p>
                    {!localPodcastBrowse ? (
                      <Link
                        className={browseButton}
                        to={
                          value.category === "podcast" ? "/podcast" : "/library"
                        }
                      >
                        {t(
                          value.category === "podcast"
                            ? "podcast:tabs.listen"
                            : "navigation:dashboard.actions.openSources",
                        )}
                      </Link>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
            <div>
              {grouped
                ? visibleBooks.map((book) => {
                    const bookOpen = expanded.includes(book.id);
                    return (
                      <ReviewBookGroup
                        key={book.id}
                        book={
                          localPodcastBrowse
                            ? { ...book, cover_url: null }
                            : book
                        }
                        category={value.category}
                        disabled={!unitsAdmitted}
                        expanded={bookOpen}
                        onExpand={() => toggleExpanded(book.id)}
                      >
                        {bookOpen &&
                          book.units.map((unit) => (
                            <ReviewUnitCard
                              key={unit.id}
                              unit={unit}
                              sourceMaterialStatus={book.material_status}
                              scope={retained?.scope ?? scope}
                              density={value.density}
                              disabled={!unitsAdmitted}
                              expanded={expanded.includes(unit.id)}
                              onExpand={
                                runtime?.isDesktop &&
                                unit.material_status !== "unresolved"
                                  ? undefined
                                  : () => toggleExpanded(unit.id)
                              }
                              onOpen={(entry) => open(unit, entry)}
                            />
                          ))}
                      </ReviewBookGroup>
                    );
                  })
                : visibleUnits.map((unit) => (
                    <ReviewUnitCard
                      key={unit.id}
                      unit={unit}
                      sourceMaterialStatus={
                        (
                          directory.data.items.find(
                            (source) => source.id === unit.source_id,
                          ) ??
                          sources.data.items.find(
                            (source) => source.id === unit.source_id,
                          )
                        )?.material_status
                      }
                      scope={retained?.scope ?? scope}
                      density={value.density}
                      disabled={!unitsAdmitted}
                      expanded={expanded.includes(unit.id)}
                      onExpand={() => toggleExpanded(unit.id)}
                      onOpen={(entry) => open(unit, entry)}
                      onSource={() =>
                        change({
                          ...value,
                          source: unit.source_id,
                          view: "book",
                        })
                      }
                    />
                  ))}
            </div>
            {unitsAdmitted && browse.data.paginationError ? (
              <button
                className={`${browseButton} my-4 w-full`}
                onClick={() => void refreshUnits()}
                disabled={browse.data.isRefreshing}
              >
                {t("common:actions.retry")}
              </button>
            ) : (
              <BrowseMore
                root={main}
                hasMore={unitsAdmitted && browse.data.hasMore}
                loading={
                  browse.data.isLoading ||
                  browse.data.isRefreshing ||
                  browse.data.isLoadingMore
                }
                onMore={browse.actions.loadMore}
              />
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
