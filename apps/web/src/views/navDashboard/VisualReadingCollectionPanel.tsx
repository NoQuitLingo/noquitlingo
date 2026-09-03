import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Images,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  ScanText,
} from "lucide-react";

import {
  getComicOcrItemJob,
  startComicOcrItemJob,
  type ContentOcrJobResponse,
} from "../../api/comic";
import { getSourceSummary } from "../../api/navDashboard";
import { visualReadingCollectionRenderer } from "./collectionRenderers";
import { CollectionSourceGrid } from "./CollectionSourceGrid";
import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";
import { elevatedCardClass } from "./coverCard";
import { buildSourceSummaryPreviewSources } from "./sourceCards";
import { findSourceCardById } from "./sourceLookup";
import { buildSourceModes } from "./sourceModes";
import { SourceDetailPanel } from "./SourceDetailPanel";
import type { SourceCard, SourceSummaryResponse } from "./types";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

const COLLECTION_DETAIL_PREVIEW_LIMIT = 5000;

const isEffectivelyFailedOcrJob = (job?: ContentOcrJobResponse | null) => {
  if (!job) return false;
  if (job.status === "failed") return true;
  if (job.status !== "completed") return false;
  return (
    job.total_targets > 0 &&
    job.processed_targets >= job.total_targets &&
    job.ready_targets === 0 &&
    job.no_text_targets === 0 &&
    job.failed_targets >= job.total_targets
  );
};

export function VisualReadingCollectionPanel({
  collectionDescription,
  collectionTitle,
  onBack,
  onNavigateMode,
  onOpenSource,
  sourceId,
}: {
  collectionDescription?: string;
  collectionTitle: string;
  onBack: () => void;
  onNavigateMode: (path: string) => void;
  onOpenSource: (source: SourceCard) => void;
  sourceId: string | null;
}) {
  const { t, formatMessage, formatter } = useI18n();
  const [sourceSummary, setSourceSummary] =
    useState<SourceSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openOcrMenuSourceId, setOpenOcrMenuSourceId] = useState<string | null>(
    null,
  );
  const [ocrJobsBySourceId, setOcrJobsBySourceId] = useState<
    Record<string, ContentOcrJobResponse | null>
  >({});
  const [startingOcrSourceIds, setStartingOcrSourceIds] = useState<
    Record<string, boolean>
  >({});
  const [ocrErrorsBySourceId, setOcrErrorsBySourceId] = useState<
    Record<string, string>
  >({});
  const requestVersionRef = useRef(0);
  const ocrJobRequestsInFlightRef = useRef(new Set<string>());

  const loadData = useCallback(
    async (options?: { force?: boolean }) => {
      if (loaded && options?.force !== true) {
        return;
      }

      setLoading(true);
      setError(null);
      const requestVersion = ++requestVersionRef.current;

      try {
        const summaryResp = (await getSourceSummary({
          collection: "visual-reading",
          previewLimit: COLLECTION_DETAIL_PREVIEW_LIMIT,
        })) as SourceSummaryResponse;
        if (requestVersion !== requestVersionRef.current) return;
        setSourceSummary(summaryResp);
        setLoaded(true);
      } catch (e: unknown) {
        if (requestVersion !== requestVersionRef.current) return;
        const feedback = resolveWebActionFailure(
          e,
          {
            titleDescriptor: describeMessage(
              "navigation:dashboard.visualReading.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "navigation:dashboard.visualReading.unavailableMessage",
            ),
          },
          { operation: "home.visual_reading_sources.load" },
        );
        setError(formatMessage(feedback.messageDescriptor));
      } finally {
        if (requestVersion === requestVersionRef.current) {
          setLoading(false);
        }
      }
    },
    [formatMessage, loaded],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const sources = useMemo(
    () =>
      buildSourceSummaryPreviewSources(sourceSummary, {
        formatNumber: formatter.formatNumber,
        t,
      })["visual-reading"],
    [formatter, sourceSummary, t],
  );

  const ocrSourceIds = useMemo(
    () =>
      sources
        .filter((source) => source.sourceType === "comic" && !source.isProblem)
        .map((source) => `comic:${source.itemId}:0`),
    [sources],
  );

  const refreshOcrJob = useCallback(
    async (sourceId: string, options?: RequestInit) => {
      if (ocrJobRequestsInFlightRef.current.has(sourceId)) {
        return null;
      }
      ocrJobRequestsInFlightRef.current.add(sourceId);
      try {
        const response = await getComicOcrItemJob(sourceId, options);
        setOcrJobsBySourceId((current) => ({
          ...current,
          [sourceId]: response.job ?? null,
        }));
        return response.job ?? null;
      } finally {
        ocrJobRequestsInFlightRef.current.delete(sourceId);
      }
    },
    [],
  );

  useEffect(() => {
    if (!loaded || ocrSourceIds.length === 0) return;

    const controller = new AbortController();
    for (const sourceId of ocrSourceIds) {
      void refreshOcrJob(sourceId, { signal: controller.signal }).catch(
        (error) => {
          if (error instanceof DOMException && error.name === "AbortError")
            return;
          reportWebActionFailure(error, {
            operation: "comic.ocr.status.load",
            severity: "warning",
          });
        },
      );
    }
    return () => controller.abort();
  }, [loaded, ocrSourceIds, refreshOcrJob]);

  const hasActiveOcrJob = useMemo(
    () =>
      Object.values(ocrJobsBySourceId).some(
        (job) => job?.status === "queued" || job?.status === "processing",
      ),
    [ocrJobsBySourceId],
  );

  useEffect(() => {
    if (!hasActiveOcrJob) return;

    const intervalId = window.setInterval(() => {
      for (const [sourceId, job] of Object.entries(ocrJobsBySourceId)) {
        if (job?.status === "queued" || job?.status === "processing") {
          void refreshOcrJob(sourceId).catch(() => undefined);
        }
      }
    }, 2000);
    return () => window.clearInterval(intervalId);
  }, [hasActiveOcrJob, ocrJobsBySourceId, refreshOcrJob]);

  const startOcrJob = useCallback(
    async (source: SourceCard) => {
      const ocrSourceId = `comic:${source.itemId}:0`;
      setStartingOcrSourceIds((current) => ({
        ...current,
        [ocrSourceId]: true,
      }));
      setOcrErrorsBySourceId((current) => {
        const next = { ...current };
        delete next[ocrSourceId];
        return next;
      });
      try {
        const job = await startComicOcrItemJob(ocrSourceId, source.title);
        setOcrJobsBySourceId((current) => ({ ...current, [ocrSourceId]: job }));
        setOpenOcrMenuSourceId(null);
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "navigation:dashboard.visualReading.ocrStartTitle",
            ),
            messageDescriptor: describeMessage(
              "navigation:dashboard.visualReading.ocrStartMessage",
            ),
          },
          { operation: "comic.ocr.start" },
        );
        setOcrErrorsBySourceId((current) => ({
          ...current,
          [ocrSourceId]: formatMessage(feedback.messageDescriptor),
        }));
      } finally {
        setStartingOcrSourceIds((current) => ({
          ...current,
          [ocrSourceId]: false,
        }));
      }
    },
    [formatMessage],
  );

  const activeSource = useMemo(
    () => findSourceCardById(sources, sourceId),
    [sourceId, sources],
  );
  const sourceModes = useMemo(
    () => buildSourceModes({ activeSource, epubDetails: {}, t }),
    [activeSource, t],
  );

  if (sourceId) {
    return (
      <SourceDetailPanel
        activeSource={activeSource}
        collectionTitle={collectionTitle}
        error={error}
        LoadingSkeleton={visualReadingCollectionRenderer.LoadingSkeleton}
        loading={loading}
        onBack={onBack}
        onNavigateMode={onNavigateMode}
        onRetry={() => void loadData({ force: true })}
        sourceModes={sourceModes}
        sourcesLoaded={loaded}
      />
    );
  }

  return (
    <CollectionSourceGrid
      collectionDescription={collectionDescription}
      collectionTitle={collectionTitle}
      emptyContent={
        <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-action-primary-bg">
            <Images className="h-6 w-6" />
          </div>
          <p className="text-base font-bold text-text-primary">
            {t("navigation:dashboard.visualReading.emptyTitle")}
          </p>
          <p className="mt-2 text-sm leading-relaxed text-text-muted">
            {t("navigation:dashboard.visualReading.emptyMessage")}
          </p>
          <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-text-muted">
            {t("navigation:dashboard.visualReading.formats")}
          </p>
        </div>
      }
      error={error}
      loading={loading}
      onBack={onBack}
      onOpenSource={onOpenSource}
      onRetry={() => void loadData({ force: true })}
      renderCardActions={(source) => {
        if (source.sourceType !== "comic" || source.isProblem) return null;

        const ocrSourceId = `comic:${source.itemId}:0`;
        const job = ocrJobsBySourceId[ocrSourceId];
        const isStarting = startingOcrSourceIds[ocrSourceId] === true;
        const isOpen = openOcrMenuSourceId === source.id;
        const actionLabel = isEffectivelyFailedOcrJob(job)
          ? t("navigation:dashboard.visualReading.retryOcr")
          : t("navigation:dashboard.visualReading.ocrAllPages");

        return (
          <div className="relative">
            {isOpen ? (
              <div
                role="menu"
                className="absolute right-0 top-0 z-30 flex w-8 flex-col items-center gap-1 bg-transparent"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  aria-label={t(
                    "navigation:dashboard.visualReading.closeActions",
                  )}
                  aria-expanded="true"
                  onClick={() => setOpenOcrMenuSourceId(null)}
                  className={coverOverlayActionMenuButtonClass}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  role="menuitem"
                  aria-label={actionLabel}
                  disabled={isStarting}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    void startOcrJob(source);
                  }}
                  className={coverOverlayActionMenuButtonClass}
                >
                  {isStarting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : isEffectivelyFailedOcrJob(job) ? (
                    <RefreshCw className="h-4 w-4" />
                  ) : (
                    <ScanText className="h-4 w-4" />
                  )}
                </button>
              </div>
            ) : (
              <button
                type="button"
                aria-label={t(
                  "navigation:dashboard.visualReading.comicActions",
                )}
                aria-expanded="false"
                aria-haspopup="menu"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenOcrMenuSourceId(source.id);
                }}
                className={coverOverlayActionMenuButtonClass}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            )}
          </div>
        );
      }}
      renderCardOverlay={(source) => {
        if (source.sourceType !== "comic" || source.isProblem) return null;

        const ocrSourceId = `comic:${source.itemId}:0`;
        const job = ocrJobsBySourceId[ocrSourceId];
        const ocrError = ocrErrorsBySourceId[ocrSourceId];
        if (ocrError) {
          return (
            <div
              role="alert"
              className="absolute inset-x-3 bottom-3 rounded-lg bg-status-danger-bg/95 p-2 text-[11px] font-semibold text-status-danger-fg shadow-soft backdrop-blur"
            >
              {ocrError}
            </div>
          );
        }
        if (!job) return null;

        if (isEffectivelyFailedOcrJob(job)) {
          return (
            <div className="absolute inset-x-3 bottom-3 rounded-full bg-status-danger-bg/90 px-2 py-1 text-[11px] font-bold text-status-danger-fg shadow-soft backdrop-blur">
              {t("navigation:dashboard.visualReading.ocrFailed")}
            </div>
          );
        }

        if (job.status === "completed") {
          return (
            <div className="absolute inset-x-3 bottom-3 flex items-center gap-1 rounded-full bg-status-success-bg/90 px-2 py-1 text-[11px] font-bold text-status-success-fg shadow-soft backdrop-blur">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{t("navigation:dashboard.visualReading.ocrReady")}</span>
            </div>
          );
        }

        if (job.status !== "queued" && job.status !== "processing") return null;

        const progress = Math.max(
          0,
          Math.min(100, Math.round(job.progress_percent || 0)),
        );
        return (
          <div className="absolute inset-x-3 bottom-3 rounded-lg bg-surface-card/92 p-2 shadow-soft backdrop-blur">
            <div className="mb-1 flex items-center gap-1 text-[11px] font-bold text-text-primary">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>
                {t("navigation:dashboard.visualReading.ocrProgress", {
                  percent: formatter.formatNumber(progress),
                })}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-border-subtle">
              <div
                className="h-full rounded-full bg-action-primary-bg"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        );
      }}
      renderer={visualReadingCollectionRenderer}
      sources={sources}
      sourcesLoaded={loaded}
    />
  );
}
