import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hasSentenceStudyCapableUnits,
  selectSentenceStudyResumeSourceId,
} from "@lumoralingo/shared";

import {
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getSourceSummary,
} from "../../api/navDashboard";
import { ApiError } from "../../api/auth";
import { getUnifiedArticleActivityTimestamp } from "../../components/shared/articleMetricLabel";
import { readingCollectionRenderer } from "./collectionRenderers";
import { CollectionSourceGrid } from "./CollectionSourceGrid";
import { reserveEpubDetailRequest } from "./epubDetailRequests";
import {
  buildEpubCatalogMetaMap,
  buildEpubCoverMap,
  buildSourceSummaryPreviewSources,
  safeTitle,
} from "./sourceCards";
import { findSourceCardById } from "./sourceLookup";
import { buildSourceModes } from "./sourceModes";
import { SourceDetailPanel } from "./SourceDetailPanel";
import type {
  EpubCatalogItem,
  EpubCatalogMeta,
  EpubDetail,
  SourceCard,
  SourceSummaryResponse,
  UnitItem,
} from "./types";

const COLLECTION_DETAIL_PREVIEW_LIMIT = 5000;

const getEpubDetailErrorMessage = (error: unknown) => {
  if (error instanceof ApiError) {
    const details = error.details;
    if (details && typeof details === "object") {
      const detailRecord = details as Record<string, unknown>;
      if (typeof detailRecord.message === "string" && detailRecord.message.trim()) {
        return detailRecord.message.trim();
      }
      if (typeof detailRecord.error === "string" && detailRecord.error.trim()) {
        return detailRecord.error.trim();
      }
    }
    return error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return "This source couldn't be opened.";
};

export function ReadingCollectionPanel({
  collectionDescription,
  collectionTitle,
  onBack,
  onNavigateMode,
  onOpenSource,
  sourceId,
}: {
  collectionDescription: string;
  collectionTitle: string;
  onBack: () => void;
  onNavigateMode: (path: string) => void;
  onOpenSource: (source: SourceCard) => void;
  sourceId: string | null;
}) {
  const [sourceSummary, setSourceSummary] =
    useState<SourceSummaryResponse | null>(null);
  const [epubCoverByItemId, setEpubCoverByItemId] = useState<
    Record<string, string>
  >({});
  const [epubCatalogMetaByItemId, setEpubCatalogMetaByItemId] = useState<
    Record<string, EpubCatalogMeta>
  >({});
  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>({});
  const epubDetailsRef = useRef<Record<string, EpubDetail>>({});
  const reservedEpubDetailRequestsRef = useRef<Set<string>>(new Set());
  const requestVersionRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    epubDetailsRef.current = epubDetails;
  }, [epubDetails]);

  const loadData = useCallback(
    async (options?: { force?: boolean }) => {
      const force = options?.force === true;
      if (loaded && !force) {
        return;
      }

      setLoading(true);
      setError(null);
      const requestVersion = ++requestVersionRef.current;

      try {
        const [summaryResp, catalogResp] = await Promise.all([
          getSourceSummary({
            collection: "reading",
            previewLimit: COLLECTION_DETAIL_PREVIEW_LIMIT,
          }) as Promise<SourceSummaryResponse>,
          getEpubCatalog().catch(() => ({ items: [] })),
        ]);
        if (requestVersion !== requestVersionRef.current) return;

        setSourceSummary(summaryResp);
        const catalogItems = Array.isArray(catalogResp?.items)
          ? (catalogResp.items as EpubCatalogItem[])
          : [];
        setEpubCoverByItemId(buildEpubCoverMap(catalogItems));
        setEpubCatalogMetaByItemId(buildEpubCatalogMetaMap(catalogItems));
        setLoaded(true);
      } catch (e: unknown) {
        if (requestVersion !== requestVersionRef.current) return;
        setError(e instanceof Error ? e.message : "Failed to load sources");
      } finally {
        if (requestVersion === requestVersionRef.current) {
          setLoading(false);
        }
      }
    },
    [loaded],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const ensureEpubDetail = useCallback(async (bookId: string) => {
    if (
      !reserveEpubDetailRequest(
        bookId,
        epubDetailsRef.current,
        reservedEpubDetailRequestsRef.current,
      )
    ) {
      return;
    }

    setEpubDetails((prev) => {
      if (prev[bookId]) return prev;
      return {
        ...prev,
        [bookId]: {
          loading: true,
          resumeSourceId: null,
          resumeStudySourceId: null,
          hasSentenceStudyUnits: false,
          chapterCount: 0,
          studiedCount: 0,
          error: null,
        },
      };
    });

    try {
      const data = (await getEpubUnitsWithStatus(bookId)) as {
        units?: UnitItem[];
      };
      const units = Array.isArray(data.units) ? data.units : [];
      const withActivity = [...units].sort((a, b) => {
        const aTs = getUnifiedArticleActivityTimestamp(a);
        const bTs = getUnifiedArticleActivityTimestamp(b);
        return bTs - aTs;
      });

      const resumeSourceId = withActivity[0]?.source_id || null;
      const resumeStudySourceId = selectSentenceStudyResumeSourceId(withActivity);
      const hasSentenceStudyUnits = hasSentenceStudyCapableUnits(units);
      const studiedCount = units.filter(
        (unit) => unit.status === "in_progress" || unit.status === "completed",
      ).length;

      setEpubDetails((prev) => ({
        ...prev,
        [bookId]: {
          loading: false,
          resumeSourceId,
          resumeStudySourceId,
          hasSentenceStudyUnits,
          chapterCount: units.length,
          studiedCount,
          error: null,
        },
      }));
    } catch (detailError) {
      const errorMessage = getEpubDetailErrorMessage(detailError);
      setEpubDetails((prev) => ({
        ...prev,
        [bookId]: {
          loading: false,
          resumeSourceId: null,
          resumeStudySourceId: null,
          hasSentenceStudyUnits: false,
          chapterCount: 0,
          studiedCount: 0,
          error: errorMessage,
        },
      }));
    }
  }, []);

  const sources = useMemo(
    () => {
      const readingSources = buildSourceSummaryPreviewSources(sourceSummary).reading;
      return readingSources.map((source) => {
        const detail = epubDetails[source.itemId];
        const catalogMeta = epubCatalogMetaByItemId[source.itemId];
        const failedConversion = catalogMeta?.indexStatus === "failed";
        const detailError =
          typeof detail?.error === "string" && detail.error.trim()
            ? detail.error.trim()
            : "";
        const hasProblem = source.isProblem || failedConversion || Boolean(detailError);
        const sourceFormat = safeTitle(catalogMeta?.sourceFormat, "")
          .trim()
          .toUpperCase();
        const sourceProblemLabel = source.problemLabel?.trim() || "";
        const sourceProblemDetail = source.problemDetail?.trim() || "";
        const fallbackFailureLabel =
          failedConversion && sourceFormat && sourceFormat !== "EPUB"
            ? `${sourceFormat} conversion failed`
            : "Conversion failed";
        const fallbackFailureSummary =
          failedConversion && sourceFormat && sourceFormat !== "EPUB"
            ? `${fallbackFailureLabel}. Import a DRM-free EPUB instead.`
            : "This local book couldn't be indexed. Import a valid DRM-free EPUB instead.";
        const failureLabel = sourceProblemLabel || fallbackFailureLabel;
        const failureSummary = sourceProblemDetail || fallbackFailureSummary;
        const problemDetail = failedConversion
          ? failureSummary
          : detailError || source.problemDetail;

        return {
          ...source,
          coverImage:
            source.coverImage ||
            catalogMeta?.coverImage ||
            epubCoverByItemId[source.itemId] ||
            undefined,
          stat: hasProblem
            ? failedConversion
              ? failureLabel
              : detailError
                ? "Unavailable"
                : source.stat
            : detail
              ? `${detail.studiedCount}/${Math.max(detail.chapterCount, 1)} active`
              : source.stat,
          ...(hasProblem
            ? {
                summary: problemDetail || source.summary,
                isProblem: true,
                problemLabel: failedConversion
                  ? failureLabel
                  : source.problemLabel || "Unavailable",
                problemDetail,
              }
            : {}),
        };
      });
    },
    [
      epubCatalogMetaByItemId,
      epubCoverByItemId,
      epubDetails,
      sourceSummary,
    ],
  );
  const activeSource = useMemo(
    () => findSourceCardById(sources, sourceId),
    [sourceId, sources],
  );
  const sourceModes = useMemo(
    () => buildSourceModes({ activeSource, epubDetails }),
    [activeSource, epubDetails],
  );

  useEffect(() => {
    if (activeSource?.sourceType === "epub" && !activeSource.isProblem) {
      void ensureEpubDetail(activeSource.itemId);
    }
  }, [activeSource, ensureEpubDetail]);

  if (sourceId) {
    return (
      <SourceDetailPanel
        activeSource={activeSource}
        collectionTitle={collectionTitle}
        epubDetailLoading={
          activeSource?.sourceType === "epub" &&
          Boolean(epubDetails[activeSource.itemId]?.loading)
        }
        error={error}
        LoadingSkeleton={readingCollectionRenderer.LoadingSkeleton}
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
      emptyAction={{
        label: "Open Sources",
        onClick: () => onNavigateMode("/sources"),
      }}
      error={error}
      loading={loading}
      onBack={onBack}
      onOpenSource={onOpenSource}
      onRetry={() => void loadData({ force: true })}
      renderer={readingCollectionRenderer}
      sources={sources}
      sourcesLoaded={loaded}
    />
  );
}
