import { useEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import {
  assertReadRefreshSucceeded,
  type ReviewPreviewLaunch,
} from "@lumoralingo/shared";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  BookOpen,
  Brain,
  CheckCircle2,
  Headphones,
  Loader2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  isMessageDescriptor,
  message,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import AppTopNav from "../components/layout/AppTopNav";
import { ForwardArrowIcon } from "../components/ui/DirectionalIcons";
import { useOptionalToast } from "../components/ui/Toast";
import { CoverArtwork } from "./navDashboard/coverCard";
import { resolveLargeCoverImageUrl } from "../utils/coverResource";
import { ReviewModeNavigator } from "./reviewWorkspace/ReviewModeNavigator";
import {
  requestReviewWorkspaceRefresh,
  useReviewWorkspaceData,
} from "./reviewWorkspace/useReviewWorkspaceData";
import { useOptionalDesktopRuntime } from "../context/DesktopRuntimeContext";
import {
  buildReviewLaunchHref,
  buildReadingReviewHref,
  normalizeReviewTab,
  selectReviewWorkspaceMode,
  type ReviewModeId,
  type ReviewWorkspaceData,
  type ReviewWorkspaceInputData,
  type ContentReviewWorkspaceItem,
  type ReadingReviewWorkspaceItem,
  type SentencePreviewItem,
} from "./reviewWorkspace/workspaceData";
import { useDetailedActivitySource } from "../currentActivity/useDetailedActivitySource";
import { PodcastReviewInventorySummary } from "../components/podcast/PodcastReviewClipSurfaces";
import { reportWebActionFailure } from "../utils/actionFailureReporting";
import {
  flushPendingPodcastClipUploads,
  listPendingPodcastClipUploads,
  subscribePendingPodcastClipUploads,
  type PodcastClipUploadProgress,
} from "../utils/podcastClipUploadQueue";

interface ReviewHubProps {
  initialData?: ReviewWorkspaceInputData;
  showTopNav?: boolean;
}

interface ModeCopy {
  titleKey: MessageKey;
  eyebrowKey: MessageKey;
  descriptionKey: MessageKey;
  emptyTitleKey: MessageKey;
  emptyDescriptionKey: MessageKey;
  ctaKey: MessageKey;
  fallbackCtaKey: MessageKey;
  icon: LucideIcon;
}

const RECENT_REVIEW_MODE_KEY = "lumoralingo.review.recentMode";

const MODE_COPY: Record<ReviewModeId, ModeCopy> = {
  sentence: {
    titleKey: "learning:reviewHub.modes.sentence.title",
    eyebrowKey: "learning:reviewHub.modes.sentence.eyebrow",
    descriptionKey: "learning:reviewHub.modes.sentence.description",
    emptyTitleKey: "learning:reviewHub.modes.sentence.emptyTitle",
    emptyDescriptionKey: "learning:reviewHub.modes.sentence.emptyDescription",
    ctaKey: "learning:reviewHub.modes.sentence.start",
    fallbackCtaKey: "learning:reviewHub.modes.sentence.fallback",
    icon: Brain,
  },
  reading: {
    titleKey: "learning:reviewHub.modes.reading.title",
    eyebrowKey: "learning:reviewHub.modes.reading.eyebrow",
    descriptionKey: "learning:reviewHub.modes.reading.description",
    emptyTitleKey: "learning:reviewHub.modes.reading.emptyTitle",
    emptyDescriptionKey: "learning:reviewHub.modes.reading.emptyDescription",
    ctaKey: "learning:reviewHub.modes.reading.start",
    fallbackCtaKey: "learning:reviewHub.modes.reading.fallback",
    icon: BookOpen,
  },
  podcast: {
    titleKey: "learning:reviewHub.modes.podcast.title",
    eyebrowKey: "learning:reviewHub.modes.podcast.eyebrow",
    descriptionKey: "learning:reviewHub.modes.podcast.description",
    emptyTitleKey: "learning:reviewHub.modes.podcast.emptyTitle",
    emptyDescriptionKey: "learning:reviewHub.modes.podcast.emptyDescription",
    ctaKey: "learning:reviewHub.modes.podcast.start",
    fallbackCtaKey: "learning:reviewHub.modes.podcast.fallback",
    icon: Headphones,
  },
};

const coverToneByMode: Record<ReviewModeId, string> = {
  sentence:
    "from-action-secondary-bg/24 via-surface-card/95 to-status-info-fg/22",
  reading:
    "from-status-success-fg/24 via-surface-card/95 to-action-primary-bg/20",
  podcast:
    "from-status-warning-fg/24 via-surface-card/95 to-action-secondary-bg/22",
};

const reviewCoverBadgeClass =
  "rounded-full border border-border-default/70 bg-surface-card/85 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-text-primary backdrop-blur-xl";

type ReviewMediaItem = ContentReviewWorkspaceItem | ReadingReviewWorkspaceItem;

const metadataCover = (item: ReviewMediaItem | null) => {
  const metadata = item?.metadata || item?.metadata_json;
  return metadata && typeof metadata === "object"
    ? resolveLargeCoverImageUrl(metadata)
    : undefined;
};

const metadataString = (item: ReviewMediaItem | null, key: string) => {
  const metadata = item?.metadata || item?.metadata_json;
  if (!metadata || typeof metadata !== "object") return undefined;
  const value = metadata[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

const sentenceCover = (item: SentencePreviewItem | undefined) =>
  resolveLargeCoverImageUrl(item);

const sentencePreviewTitle = (
  item: SentencePreviewItem | undefined,
  fallback: string,
) => {
  const text = item?.sentence_text?.trim();
  return text || fallback;
};

function ReviewCoverStage({
  mode,
  title,
  subtitle,
  captionLabel,
  imageUrl,
  statusLabel,
}: {
  mode: ReviewModeId;
  title: string;
  subtitle: string;
  captionLabel?: string;
  imageUrl?: string;
  statusLabel: string;
}) {
  const { t } = useI18n();
  return (
    <div
      data-review-cover="true"
      className={`relative mx-auto flex aspect-[3/4] w-full max-w-[19rem] shrink-0 overflow-hidden rounded-[1.35rem] border border-border-default bg-gradient-to-br ${coverToneByMode[mode]} shadow-card sm:max-w-[23rem] md:aspect-[4/5] lg:max-w-[26rem]`}
    >
      {imageUrl ? (
        <CoverArtwork
          src={imageUrl}
          alt=""
          loading="eager"
          fetchPriority="high"
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <>
          <div className="absolute inset-0 bg-[linear-gradient(145deg,rgb(var(--color-status-warning-fg-rgb)/0.20)_0%,rgb(var(--color-surface-card-rgb)/0.94)_42%,rgb(var(--color-action-primary-bg-rgb)/0.20)_100%)]" />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_24%_16%,rgb(var(--color-surface-card-rgb)/0.42),transparent_44%),linear-gradient(180deg,rgb(var(--color-status-info-fg-rgb)/0.12)_0%,rgb(var(--color-surface-card-rgb)/0.01)_46%,rgb(var(--color-action-secondary-bg-rgb)/0.14)_100%)]" />
          <span className="sr-only">{t("learning:reviewHub.mockCover")}</span>
          <div className="absolute inset-x-[11%] top-[16%] bottom-[13%] flex flex-col items-center justify-center overflow-hidden text-center">
            <p className="line-clamp-4 break-words font-serif text-[1.35rem] font-semibold leading-[1.12] text-text-primary [overflow-wrap:anywhere] sm:text-[1.7rem]">
              {title}
            </p>
            <p className="mt-3 line-clamp-2 break-words text-[0.62rem] font-semibold uppercase tracking-[0.16em] text-text-secondary [overflow-wrap:anywhere]">
              {subtitle}
            </p>
          </div>
        </>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/55 via-transparent to-surface-raised/25" />
      <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2">
        <span
          className={reviewCoverBadgeClass}
          data-review-cover-badge="eyebrow"
        >
          {t(MODE_COPY[mode].eyebrowKey)}
        </span>
        <span
          className={reviewCoverBadgeClass}
          data-review-cover-badge="status"
        >
          {statusLabel}
        </span>
      </div>
      {captionLabel ? (
        <div className="absolute inset-x-4 bottom-4 flex items-end justify-end gap-3">
          <span
            className="max-w-[12rem] truncate rounded-full border border-border-default/70 bg-surface-card/85 px-2.5 py-1 text-xs font-semibold leading-5 text-text-primary backdrop-blur-xl transition-[max-width] duration-200 hover:max-w-[calc(100%-2rem)] focus-visible:max-w-[calc(100%-2rem)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus sm:max-w-[14rem] sm:text-sm"
            data-review-cover-badge="caption"
            tabIndex={0}
            title={captionLabel}
          >
            {captionLabel}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function ReviewWorkspaceLoading() {
  const { t } = useI18n();
  return (
    <section className="mx-auto mt-6 flex max-w-5xl items-center gap-3 rounded-[2rem] border border-border bg-surface-card/90 p-6 text-sm text-text-secondary shadow-sm backdrop-blur-xl">
      <Loader2 className="h-4 w-4 animate-spin" />
      {t("learning:reviewHub.loading")}
    </section>
  );
}

export function ReviewWorkspaceError({
  message,
  onRetry,
}: {
  message: MessageDescriptor;
  onRetry: () => void;
}) {
  const { formatMessage, t } = useI18n();
  return (
    <section className="mx-auto mt-6 max-w-5xl rounded-[2rem] border border-status-error-fg/30 bg-surface-card/90 p-6 shadow-sm backdrop-blur-xl">
      <h2 className="text-sm font-semibold text-status-error-fg">
        {t("learning:reviewHub.unavailableTitle")}
      </h2>
      <p className="mt-2 text-sm leading-6 text-text-secondary">
        {isMessageDescriptor(message) ? formatMessage(message) : message}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
      >
        {t("learning:reviewHub.retry")}
      </button>
    </section>
  );
}

function ReviewWorkspaceEmpty() {
  const { t } = useI18n();
  return (
    <section className="mx-auto mt-4 flex min-h-0 w-full max-w-5xl flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-1 py-5 md:mt-5 md:gap-7 lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-center lg:px-4">
      <span className="sr-only">{t("learning:reviewHub.coverA11y")}</span>
      <ReviewCoverStage
        mode="sentence"
        title={t("learning:reviewHub.noItems")}
        subtitle={t("learning:reviewHub.allCaughtUp")}
        statusLabel={t("learning:reviewHub.clear")}
      />
      <div className="w-full max-w-xl text-center lg:text-start">
        <div className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-card/80 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted backdrop-blur-xl">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {t("learning:reviewHub.allCaughtUp")}
        </div>
        <h1 className="mt-4 text-2xl font-semibold leading-tight tracking-tight text-text-primary md:text-4xl">
          {t("learning:reviewHub.noItems")}
        </h1>
        <p className="mt-3 text-sm leading-6 text-text-secondary md:text-base">
          {t("learning:reviewHub.allDoneDescription")}
        </p>
        <div className="mt-5 inline-flex rounded-full border border-border bg-surface-card/80 px-4 py-2 text-sm font-semibold text-text-primary backdrop-blur-xl">
          {t("learning:reviewHub.statusClear")}
        </div>
      </div>
    </section>
  );
}

function ActiveModePanel({
  activeMode,
  data,
  resolveLaunch,
  onRefresh,
}: {
  activeMode: ReviewModeId;
  data: ReviewWorkspaceData;
  resolveLaunch?: (
    mode: "reading" | "podcast",
    signal?: AbortSignal,
  ) => Promise<ReviewPreviewLaunch>;
  onRefresh: () => void;
}) {
  const navigate = useNavigate();
  const { formatter, t } = useI18n();
  const toast = useOptionalToast();
  const launchRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const [launchBusy, setLaunchBusy] = useState(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      launchRef.current?.abort();
    };
  }, []);
  const startReading = async () => {
    if (!resolveLaunch || launchRef.current) return;
    const controller = new AbortController();
    launchRef.current = controller;
    setLaunchBusy(true);
    const isCurrent = authService.captureRuntimeGuard();
    try {
      const launch = await resolveLaunch("reading", controller.signal);
      if (controller.signal.aborted) return;
      if (launch.kind === "reading")
        navigate(
          buildReadingReviewHref({
            id: launch.itemId,
            unit_source_id: launch.unitSourceId,
            title: "",
          }),
        );
      else onRefresh();
    } catch (error) {
      if (
        !controller.signal.aborted &&
        isCurrent() &&
        !(error instanceof CacheReadError && error.code === "obsolete")
      ) {
        toast?.addToast(
          t("learning:reviewHub.unavailableMessage"),
          "info",
          4500,
        );
        reportWebActionFailure(error, {
          operation: "review.workspace.start",
          severity: "warning",
        });
      }
    } finally {
      if (launchRef.current === controller) {
        launchRef.current = null;
        if (!controller.signal.aborted) setLaunchBusy(false);
      }
    }
  };
  const [syncDetailsVisible, setSyncDetailsVisible] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  const [localPendingSyncCount, setLocalPendingSyncCount] = useState(0);
  const [syncProgress, setSyncProgress] =
    useState<PodcastClipUploadProgress | null>(null);
  useEffect(() => {
    if (activeMode !== "podcast") {
      setLocalPendingSyncCount(0);
      setSyncProgress(null);
      return;
    }
    let cancelled = false;
    const refresh = () => {
      void listPendingPodcastClipUploads()
        .then((records) => {
          if (!cancelled) setLocalPendingSyncCount(records.length);
        })
        .catch((error) =>
          reportWebActionFailure(error, {
            operation: "podcast.clips.pending.inspect",
            severity: "warning",
          }),
        );
    };
    refresh();
    const unsubscribe = subscribePendingPodcastClipUploads(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [activeMode]);

  const modeCopy = MODE_COPY[activeMode];
  const copy = {
    ...modeCopy,
    title: t(modeCopy.titleKey),
    eyebrow: t(modeCopy.eyebrowKey),
    description: t(modeCopy.descriptionKey),
    emptyTitle: t(modeCopy.emptyTitleKey),
    emptyDescription: t(modeCopy.emptyDescriptionKey),
    cta: t(modeCopy.ctaKey),
    fallbackCta: t(modeCopy.fallbackCtaKey),
  };
  const Icon = copy.icon;
  const dueCount = data[activeMode].dueCount;
  const launchHref = buildReviewLaunchHref(activeMode, data);
  const hasDue =
    dueCount > 0 || (activeMode === "podcast" && data.podcast.newCount > 0);
  const contentItem =
    activeMode === "reading"
      ? data.reading.items[0] || null
      : activeMode === "podcast"
        ? data.podcast.items[0] || null
        : null;
  const sentenceItem =
    activeMode === "sentence" ? data.sentence.items[0] : undefined;
  const sentenceCoverUrl = sentenceCover(sentenceItem);
  const sideTitle = hasDue
    ? activeMode === "sentence"
      ? copy.title
      : contentItem?.title || copy.title
    : copy.emptyTitle;
  const coverTitle =
    hasDue && activeMode === "sentence"
      ? sentenceCoverUrl
        ? sentenceItem?.source_title || copy.title
        : sentencePreviewTitle(sentenceItem, copy.title)
      : sideTitle;
  const description = hasDue ? copy.description : copy.emptyDescription;
  const cta = hasDue ? copy.cta : copy.fallbackCta;
  const coverUrl =
    activeMode === "sentence" ? sentenceCoverUrl : metadataCover(contentItem);
  const contentSourceTitle = metadataString(contentItem, "source_title");
  const subtitle =
    activeMode === "sentence" && sentenceCoverUrl
      ? sentenceItem?.chapter_title ||
        sentenceItem?.source_title ||
        t("learning:reviewHub.due", {
          count: dueCount,
          formattedCount: formatter.formatNumber(dueCount),
        })
      : contentSourceTitle ||
        contentItem?.subtitle ||
        (hasDue
          ? t("learning:reviewHub.modeSubtitle", {
              title: copy.title,
              due: formatter.formatNumber(dueCount),
            })
          : t("learning:reviewHub.modeSubtitleClear", { title: copy.title }));
  const coverCaption =
    activeMode === "sentence"
      ? subtitle
      : contentSourceTitle ||
        (activeMode === "podcast"
          ? contentItem?.subtitle || undefined
          : undefined);
  const statusLabel =
    activeMode === "podcast"
      ? t("learning:reviewHub.dueNew", {
          due: formatter.formatNumber(data.podcast.dueCount),
          newCount: formatter.formatNumber(data.podcast.newCount),
        })
      : hasDue
        ? t("learning:reviewHub.due", {
            count: dueCount,
            formattedCount: formatter.formatNumber(dueCount),
          })
        : t("learning:reviewHub.clear");
  const fallbackHref = activeMode === "reading" ? "/library" : "/podcast";

  const hasPodcastBackgroundWork =
    activeMode === "podcast" &&
    (data.podcast.pendingSyncCount > 0 || data.podcast.uploadFailedCount > 0);

  if (!hasDue && activeMode !== "sentence" && !hasPodcastBackgroundWork) {
    return (
      <section className="mx-auto mt-4 flex min-h-0 w-full max-w-5xl flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-1 py-5 md:mt-5 md:gap-7 lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-center lg:px-4">
        <span className="sr-only">{t("learning:reviewHub.coverA11y")}</span>
        <ReviewCoverStage
          mode={activeMode}
          title={coverTitle}
          subtitle={subtitle}
          captionLabel={coverCaption}
          imageUrl={coverUrl}
          statusLabel={statusLabel}
        />
        <div className="w-full max-w-xl text-center lg:text-start">
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-card/80 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-text-muted backdrop-blur-xl">
            <Icon className="h-3.5 w-3.5" />
            {t("learning:reviewHub.nothingDue")}
          </div>
          <h1 className="mt-4 text-2xl font-semibold leading-tight tracking-tight text-text-primary md:text-4xl">
            {sideTitle}
          </h1>
          <p className="mt-3 text-sm leading-6 text-text-secondary md:text-base">
            {description}
          </p>
          <Link
            to={fallbackHref}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-text-primary px-5 py-3 text-sm font-semibold text-text-inverse transition-colors hover:bg-text-primary/90 sm:w-auto"
          >
            {t(
              activeMode === "reading"
                ? "learning:reviewHub.openLibrary"
                : "learning:reviewHub.openPodcasts",
            )}
            <ForwardArrowIcon className="h-4 w-4" />
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto mt-4 flex min-h-0 w-full max-w-5xl flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-1 py-5 md:mt-5 md:gap-7 lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-center lg:px-4">
      <span className="sr-only">{t("learning:reviewHub.coverA11y")}</span>
      <ReviewCoverStage
        mode={activeMode}
        title={coverTitle}
        subtitle={subtitle}
        captionLabel={coverCaption}
        imageUrl={coverUrl}
        statusLabel={statusLabel}
      />
      <div className="w-full max-w-xl text-center lg:text-start">
        <h1 className="text-2xl font-semibold leading-tight tracking-tight text-text-primary md:text-4xl">
          {sideTitle}
        </h1>
        <p className="mt-3 text-sm leading-6 text-text-secondary md:text-base">
          {description}
        </p>
        {activeMode === "podcast" ? (
          <PodcastReviewInventorySummary
            dueCount={data.podcast.dueCount}
            readyCount={data.podcast.newCount}
            pendingSyncCount={data.podcast.pendingSyncCount}
            uploadFailedCount={data.podcast.uploadFailedCount}
            syncDetailsVisible={syncDetailsVisible}
            retryingSync={retryingSync}
            syncProgress={syncProgress}
            onToggleSyncDetails={() =>
              setSyncDetailsVisible((visible) => !visible)
            }
            onRetrySync={
              localPendingSyncCount > 0
                ? () => {
                    if (retryingSync) return;
                    setRetryingSync(true);
                    const isCurrent = authService.captureRuntimeGuard();
                    void flushPendingPodcastClipUploads({
                      onProgress: setSyncProgress,
                    })
                      .then(() => {
                        if (mountedRef.current && isCurrent())
                          requestReviewWorkspaceRefresh();
                      })
                      .catch((retryError) => {
                        reportWebActionFailure(retryError, {
                          operation: "podcast.clips.sync.retry",
                        });
                        if (mountedRef.current && isCurrent())
                          toast?.addToast(
                            t("learning:reviewHub.podcast.syncFailed"),
                            "info",
                            4500,
                          );
                      })
                      .finally(() => {
                        if (mountedRef.current && isCurrent())
                          setRetryingSync(false);
                      });
                  }
                : undefined
            }
            onStartDue={() => navigate("/review/podcast-clips?queue=due")}
            onStartNew={() => navigate("/review/podcast-clips?queue=new")}
          />
        ) : activeMode === "reading" && resolveLaunch ? (
          <>
            <button
              type="button"
              disabled={launchBusy}
              onClick={() => void startReading()}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-text-primary px-5 py-3 text-sm font-semibold text-text-inverse transition-colors hover:bg-text-primary/90 disabled:opacity-60 sm:w-auto"
            >
              {launchBusy ? t("common:status.loading") : cta}
              <ForwardArrowIcon className="h-4 w-4" />
            </button>
          </>
        ) : (
          <Link
            to={launchHref}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-text-primary px-5 py-3 text-sm font-semibold text-text-inverse transition-colors hover:bg-text-primary/90 sm:w-auto"
          >
            {cta}
            <ForwardArrowIcon className="h-4 w-4" />
          </Link>
        )}
      </div>
    </section>
  );
}

const ReviewHub = ({ initialData, showTopNav = true }: ReviewHubProps) => {
  const location = useLocation();
  const { formatter, t } = useI18n();
  const desktopRuntime = useOptionalDesktopRuntime();
  const isDesktopLocalOnly =
    Boolean(desktopRuntime?.isDesktop) &&
    desktopRuntime?.desktopRuntimeMode === "local-only";
  const {
    data,
    loading,
    error,
    errors,
    retry,
    ready,
    complete,
    scope,
    resolveLaunch,
  } = useReviewWorkspaceData(initialData, !isDesktopLocalOnly);
  const toast = useOptionalToast();
  const refreshFlight = useRef<object | null>(null);
  useEffect(() => {
    refreshFlight.current = null;
    return () => {
      refreshFlight.current = null;
    };
  }, [scope]);
  const manualRefresh = async () => {
    if (refreshFlight.current) return;
    const flight = {};
    refreshFlight.current = flight;
    const isCurrent = authService.captureRuntimeGuard();
    try {
      assertReadRefreshSucceeded(await retry());
    } catch {
      if (refreshFlight.current === flight && isCurrent())
        toast?.addToast(
          t("learning:reviewHub.unavailableMessage"),
          "info",
          4500,
        );
    } finally {
      if (refreshFlight.current === flight) refreshFlight.current = null;
    }
  };
  const [recentMode, setRecentMode] = useState<ReviewModeId | null>(null);

  const urlMode = useMemo(
    () => normalizeReviewTab(new URLSearchParams(location.search).get("tab")),
    [location.search],
  );
  const localOnlyUrlMode =
    isDesktopLocalOnly && urlMode === "podcast" ? null : urlMode;
  const localOnlyRecentMode =
    isDesktopLocalOnly && recentMode === "podcast" ? null : recentMode;
  const activeMode =
    selectReviewWorkspaceMode(data, localOnlyUrlMode, localOnlyRecentMode) ??
    (!complete ? localOnlyUrlMode || localOnlyRecentMode || "sentence" : null);
  const nextReviewItem = activeMode ? data[activeMode].items[0] : undefined;

  useDetailedActivitySource({
    ownerId: "web:review-hub",
    domain: "review",
    activity: "choosing_review",
    title: t("learning:reviewHub.activityTitle"),
    data: {
      loading,
      error: Boolean(error),
      activeMode: activeMode || undefined,
      dueCounts: {
        sentence: data.sentence.dueCount,
        reading: data.reading.dueCount,
        podcast: data.podcast.dueCount,
      },
      nextItem: nextReviewItem
        ? {
            id: String(nextReviewItem.id),
            title:
              "title" in nextReviewItem
                ? nextReviewItem.title
                : nextReviewItem.sentence_text,
          }
        : undefined,
    },
  });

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
    <div className="relative flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary lg:bg-surface-desktopCanvas">
      {showTopNav && <AppTopNav activeTab="review" />}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-surface-raised via-surface-canvas to-surface-canvas lg:hidden" />
        <main className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-4 pt-4 md:px-8 md:pb-6 md:pt-8">
          <div className="mx-auto flex min-h-full w-full max-w-6xl flex-1 flex-col">
            <ReviewModeNavigator
              activeMode={activeMode}
              data={data}
              statusByMode={{
                sentence: ready.sentence ? undefined : "—",
                reading: ready.reading ? undefined : "—",
                podcast: ready.podcast
                  ? t("learning:reviewHub.dueNew", {
                      due: formatter.formatNumber(data.podcast.dueCount),
                      newCount: formatter.formatNumber(data.podcast.newCount),
                    })
                  : "—",
              }}
            />

            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {loading ? <ReviewWorkspaceLoading /> : null}
              {error ? (
                <ReviewWorkspaceError
                  message={error}
                  onRetry={() => void manualRefresh()}
                />
              ) : null}
              {!loading && activeMode && ready[activeMode] ? (
                <ActiveModePanel
                  key={`${scope}:${activeMode}`}
                  activeMode={activeMode}
                  data={data}
                  resolveLaunch={resolveLaunch}
                  onRefresh={() => void retry()}
                />
              ) : null}
              {!loading && activeMode && !ready[activeMode] && !error ? (
                errors?.[activeMode] ? (
                  <ReviewWorkspaceError
                    message={message("learning:reviewHub.unavailableMessage")}
                    onRetry={() => void manualRefresh()}
                  />
                ) : (
                  <ReviewWorkspaceLoading />
                )
              ) : null}
              {!loading && !error && !activeMode && complete ? (
                <ReviewWorkspaceEmpty />
              ) : null}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
};

export default ReviewHub;
