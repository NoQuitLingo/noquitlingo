import {
  message as describeMessage,
  type I18nRuntime,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  sourcesApi,
  type LocalSourceLibrarySource,
  type SourceShelfItem,
} from "@lumoralingo/api";
import {
  hasSentenceStudyCapableUnits,
  selectReadingResumeSourceId,
  selectSentenceStudyResumeSourceId,
} from "@lumoralingo/shared";

import { getEpubUnitsWithStatus } from "../../api/navDashboard";
import { readingCollectionRenderer } from "./collectionRenderers";
import { CollectionSourceGrid } from "./CollectionSourceGrid";
import { reserveEpubDetailRequest } from "./epubDetailRequests";
import { buildReadingSourceCards } from "./sourceCards";
import { findSourceCardById } from "./sourceLookup";
import { buildSourceModes } from "./sourceModes";
import { SourceDetailPanel } from "./SourceDetailPanel";
import type { EpubDetail, SourceCard, UnitItem } from "./types";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

const WEB_READING_PAGE_SIZE = 36;
const WEB_READING_SOURCE_ID = "builtin:reading:local";

type TargetSourceLookup = {
  error: string | null;
  item: SourceShelfItem | null;
  loading: boolean;
  resolved: boolean;
  sourceId: string | null;
};

const emptyTargetSourceLookup = (): TargetSourceLookup => ({
  error: null,
  item: null,
  loading: false,
  resolved: false,
  sourceId: null,
});

const isAbortError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  error.name === "AbortError";

const getRequestErrorMessage = (
  error: unknown,
  messageDescriptor: MessageDescriptor,
  operation: string,
  formatMessage: I18nRuntime["formatMessage"],
): string =>
  formatMessage(
    resolveWebActionFailure(
      error,
      {
        titleDescriptor: describeMessage(
          "navigation:dashboard.errors.readingSourceTitle",
        ),
        messageDescriptor,
      },
      { operation },
    ).messageDescriptor,
  );

const getEpubDetailErrorMessage = (
  error: unknown,
  formatMessage: I18nRuntime["formatMessage"],
) =>
  getRequestErrorMessage(
    error,
    describeMessage("navigation:dashboard.errors.readingDetailsMessage"),
    "home.reading_source.details.load",
    formatMessage,
  );

const selectReadingSource = (
  sources: LocalSourceLibrarySource[] | undefined,
): LocalSourceLibrarySource | null =>
  Array.isArray(sources)
    ? (sources.find((source) => source.source_id === WEB_READING_SOURCE_ID) ??
      null)
    : null;

const mergeSourceItems = (
  current: SourceShelfItem[],
  incoming: SourceShelfItem[],
): SourceShelfItem[] => {
  const merged = [...current];
  const indexById = new Map(
    current.map((item, index) => [item.item_db_id, index] as const),
  );

  for (const item of incoming) {
    const existingIndex = indexById.get(item.item_db_id);
    if (existingIndex === undefined) {
      indexById.set(item.item_db_id, merged.length);
      merged.push(item);
    } else {
      merged[existingIndex] = { ...merged[existingIndex], ...item };
    }
  }

  return merged;
};

const readingItemIdFromSourceId = (sourceId: string): string | null => {
  if (sourceId.startsWith("epub:")) {
    const rawItemId = sourceId.slice("epub:".length);
    const [legacyScope, ...legacyItemIdParts] = rawItemId.split(":");
    if (/^\d+$/.test(legacyScope) && legacyItemIdParts.length > 0) {
      return legacyItemIdParts.join(":") || null;
    }
    return rawItemId || null;
  }
  if (sourceId.startsWith("pdf:") && sourceId.endsWith(":0")) {
    return sourceId.slice("pdf:".length, -":0".length) || null;
  }
  return null;
};

const shelfItemMatchesSourceId = (
  item: SourceShelfItem,
  sourceId: string,
  itemId: string,
): boolean => {
  if (item.item_id !== itemId) return false;
  const sourceFormat = item.source_format?.trim().toLowerCase();
  return sourceId.startsWith("pdf:")
    ? sourceFormat === "pdf"
    : sourceId.startsWith("epub:") && sourceFormat !== "pdf";
};

const applyEpubDetails = (
  sources: SourceCard[],
  epubDetails: Record<string, EpubDetail>,
): SourceCard[] =>
  sources.map((source) => {
    if (source.sourceType !== "epub" || source.isProblem) return source;

    const detail = epubDetails[source.itemId];
    const detailError = detail?.error?.trim() || "";
    if (detailError) {
      return {
        ...source,
        summary: detailError,
        stat: "Unavailable",
        isProblem: true,
        problemLabel: "Unavailable",
        problemDetail: detailError,
      };
    }

    if (!detail || detail.loading || detail.chapterCount <= 0) return source;
    return {
      ...source,
      stat: `${detail.studiedCount}/${detail.chapterCount} active`,
    };
  });

export function ReadingCollectionPanel({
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
  const { formatMessage, formatter, t } = useI18n();
  const [pagedItems, setPagedItems] = useState<SourceShelfItem[]>([]);
  const [nextOffset, setNextOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [targetLookup, setTargetLookup] = useState<TargetSourceLookup>(
    emptyTargetSourceLookup,
  );
  const [targetRetryVersion, setTargetRetryVersion] = useState(0);
  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>(
    {},
  );

  const epubDetailsRef = useRef<Record<string, EpubDetail>>({});
  const reservedEpubDetailRequestsRef = useRef<Set<string>>(new Set());
  const initialRequestVersionRef = useRef(0);
  const targetRequestVersionRef = useRef(0);
  const initialAbortControllerRef = useRef<AbortController | null>(null);
  const loadMoreAbortControllerRef = useRef<AbortController | null>(null);
  const targetAbortControllerRef = useRef<AbortController | null>(null);
  const loadMoreInFlightRef = useRef(false);

  useEffect(() => {
    epubDetailsRef.current = epubDetails;
  }, [epubDetails]);

  const loadFirstPage = useCallback(async () => {
    const requestVersion = ++initialRequestVersionRef.current;
    initialAbortControllerRef.current?.abort();
    const controller = new AbortController();
    initialAbortControllerRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const response = await sourcesApi.getLocalSourceLibrary(
        {
          sourceId: WEB_READING_SOURCE_ID,
          itemsLimit: WEB_READING_PAGE_SIZE,
          itemsOffset: 0,
          includeCollections: false,
        },
        controller.signal,
      );
      if (requestVersion !== initialRequestVersionRef.current) return;

      const source = selectReadingSource(response.sources);
      const items = source?.items ?? [];
      const pageOffset = source?.items_offset ?? 0;
      setPagedItems(items);
      setNextOffset(pageOffset + items.length);
      setHasMore(Boolean(source?.has_more_items && items.length > 0));
      setLoadMoreError(null);
      setLoaded(true);
    } catch (requestError) {
      if (
        controller.signal.aborted ||
        isAbortError(requestError) ||
        requestVersion !== initialRequestVersionRef.current
      ) {
        return;
      }
      setError(
        getRequestErrorMessage(
          requestError,
          describeMessage("navigation:dashboard.errors.readingSourcesMessage"),
          "home.reading_sources.load",
          formatMessage,
        ),
      );
    } finally {
      if (requestVersion === initialRequestVersionRef.current) {
        setLoading(false);
      }
    }
  }, [formatMessage]);

  useEffect(() => {
    void loadFirstPage();
    return () => {
      initialRequestVersionRef.current += 1;
      initialAbortControllerRef.current?.abort();
      loadMoreAbortControllerRef.current?.abort();
    };
  }, [loadFirstPage]);

  const loadMore = useCallback(async () => {
    if (loadMoreInFlightRef.current || !hasMore) return;

    loadMoreInFlightRef.current = true;
    loadMoreAbortControllerRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortControllerRef.current = controller;
    const requestedOffset = nextOffset;

    setLoadingMore(true);
    setLoadMoreError(null);

    try {
      const response = await sourcesApi.getLocalSourceLibrary(
        {
          sourceId: WEB_READING_SOURCE_ID,
          itemsLimit: WEB_READING_PAGE_SIZE,
          itemsOffset: requestedOffset,
          includeCollections: false,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;

      const source = selectReadingSource(response.sources);
      const items = source?.items ?? [];
      const pageOffset = source?.items_offset ?? requestedOffset;
      setPagedItems((current) => mergeSourceItems(current, items));
      setNextOffset(pageOffset + items.length);
      setHasMore(Boolean(source?.has_more_items && items.length > 0));
    } catch (requestError) {
      if (controller.signal.aborted || isAbortError(requestError)) return;
      setLoadMoreError(
        getRequestErrorMessage(
          requestError,
          describeMessage("navigation:dashboard.errors.readingLoadMoreMessage"),
          "home.reading_sources.load_more",
          formatMessage,
        ),
      );
    } finally {
      if (loadMoreAbortControllerRef.current === controller) {
        loadMoreAbortControllerRef.current = null;
        loadMoreInFlightRef.current = false;
        if (!controller.signal.aborted) {
          setLoadingMore(false);
        }
      }
    }
  }, [formatMessage, hasMore, nextOffset]);

  const targetItemId = useMemo(
    () => (sourceId ? readingItemIdFromSourceId(sourceId) : null),
    [sourceId],
  );
  const pagedTargetItem = useMemo(
    () =>
      sourceId && targetItemId
        ? (pagedItems.find((item) =>
            shelfItemMatchesSourceId(item, sourceId, targetItemId),
          ) ?? null)
        : null,
    [pagedItems, sourceId, targetItemId],
  );

  useEffect(() => {
    const requestVersion = ++targetRequestVersionRef.current;
    targetAbortControllerRef.current?.abort();
    targetAbortControllerRef.current = null;

    if (!sourceId) {
      setTargetLookup(emptyTargetSourceLookup());
      return;
    }
    if (pagedTargetItem) {
      setTargetLookup({
        error: null,
        item: null,
        loading: false,
        resolved: true,
        sourceId,
      });
      return;
    }
    if (!targetItemId) {
      setTargetLookup({
        error: null,
        item: null,
        loading: false,
        resolved: true,
        sourceId,
      });
      return;
    }

    const controller = new AbortController();
    targetAbortControllerRef.current = controller;
    setTargetLookup({
      error: null,
      item: null,
      loading: true,
      resolved: false,
      sourceId,
    });

    void sourcesApi
      .getLocalSourceLibrary(
        {
          sourceId: WEB_READING_SOURCE_ID,
          itemId: targetItemId,
          itemsLimit: 1,
          itemsOffset: 0,
          includeCollections: false,
        },
        controller.signal,
      )
      .then((response) => {
        if (
          controller.signal.aborted ||
          requestVersion !== targetRequestVersionRef.current
        ) {
          return;
        }
        const source = selectReadingSource(response.sources);
        const item =
          source?.items.find((candidate) =>
            shelfItemMatchesSourceId(candidate, sourceId, targetItemId),
          ) ?? null;
        setTargetLookup({
          error: null,
          item,
          loading: false,
          resolved: true,
          sourceId,
        });
      })
      .catch((requestError: unknown) => {
        if (
          controller.signal.aborted ||
          isAbortError(requestError) ||
          requestVersion !== targetRequestVersionRef.current
        ) {
          return;
        }
        setTargetLookup({
          error: getRequestErrorMessage(
            requestError,
            describeMessage("navigation:dashboard.errors.readingSourceMessage"),
            "home.reading_source.load",
            formatMessage,
          ),
          item: null,
          loading: false,
          resolved: false,
          sourceId,
        });
      });

    return () => controller.abort();
  }, [
    formatMessage,
    pagedTargetItem,
    sourceId,
    targetItemId,
    targetRetryVersion,
  ]);

  const ensureEpubDetail = useCallback(
    async (bookId: string) => {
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
        const resumeSourceId = selectReadingResumeSourceId(units);
        const resumeStudySourceId = selectSentenceStudyResumeSourceId(units);
        const hasSentenceStudyUnits = hasSentenceStudyCapableUnits(units);
        const studiedCount = units.filter(
          (unit) =>
            unit.status === "in_progress" || unit.status === "completed",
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
        const errorMessage = getEpubDetailErrorMessage(
          detailError,
          formatMessage,
        );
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
    },
    [formatMessage],
  );

  const sources = useMemo(
    () =>
      applyEpubDetails(
        buildReadingSourceCards(pagedItems, {
          formatNumber: formatter.formatNumber,
          t,
        }),
        epubDetails,
      ),
    [epubDetails, formatter, pagedItems, t],
  );
  const targetSource = useMemo(() => {
    if (
      targetLookup.sourceId !== sourceId ||
      !targetLookup.item ||
      pagedTargetItem
    ) {
      return null;
    }
    return (
      applyEpubDetails(
        buildReadingSourceCards([targetLookup.item], {
          formatNumber: formatter.formatNumber,
          t,
        }),
        epubDetails,
      )[0] ?? null
    );
  }, [epubDetails, formatter, pagedTargetItem, sourceId, t, targetLookup]);
  const activeSource = useMemo(
    () =>
      findSourceCardById(
        targetSource ? [...sources, targetSource] : sources,
        sourceId,
      ),
    [sourceId, sources, targetSource],
  );
  const sourceModes = useMemo(
    () => buildSourceModes({ activeSource, epubDetails, t }),
    [activeSource, epubDetails, t],
  );

  useEffect(() => {
    if (activeSource?.sourceType === "epub" && !activeSource.isProblem) {
      void ensureEpubDetail(activeSource.itemId);
    }
  }, [activeSource, ensureEpubDetail]);

  if (sourceId) {
    const targetLookupMatches = targetLookup.sourceId === sourceId;
    const targetResolved =
      Boolean(activeSource) ||
      (targetLookupMatches && targetLookup.resolved) ||
      !targetItemId;
    const targetError = targetLookupMatches ? targetLookup.error : null;
    const targetLoading =
      !activeSource &&
      !targetResolved &&
      !targetError &&
      (targetLookup.loading || !targetLookupMatches);

    return (
      <SourceDetailPanel
        activeSource={activeSource}
        collectionTitle={collectionTitle}
        epubDetailLoading={
          activeSource?.sourceType === "epub" &&
          Boolean(epubDetails[activeSource.itemId]?.loading)
        }
        error={targetError}
        LoadingSkeleton={readingCollectionRenderer.LoadingSkeleton}
        loading={targetLoading}
        onBack={onBack}
        onNavigateMode={onNavigateMode}
        onRetry={() => setTargetRetryVersion((current) => current + 1)}
        sourceModes={sourceModes}
        sourcesLoaded={targetResolved}
      />
    );
  }

  return (
    <CollectionSourceGrid
      collectionDescription={collectionDescription}
      collectionTitle={collectionTitle}
      emptyAction={{
        label: t("navigation:dashboard.actions.openSources"),
        onClick: () => onNavigateMode("/sources"),
      }}
      error={error}
      hasMore={hasMore}
      loadMoreError={loadMoreError}
      loading={loading}
      loadingMore={loadingMore}
      onBack={onBack}
      onLoadMore={() => void loadMore()}
      onOpenSource={onOpenSource}
      onRetry={() => void loadFirstPage()}
      renderer={readingCollectionRenderer}
      sources={sources}
      sourcesLoaded={loaded}
    />
  );
}
