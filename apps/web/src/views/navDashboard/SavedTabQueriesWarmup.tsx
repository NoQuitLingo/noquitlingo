import { memo, useEffect, useMemo, useState } from "react";
import {
  useLibraryEntryWarmup,
  usePerformanceStatsWarmup,
  useReviewBrowseWarmup,
  useStatisticsCalendar,
} from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import { authFetch } from "../../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { restoreWebCoverLease } from "../../lib/webCoverWarmup";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import {
  BOOKS_LIBRARY_SOURCE_ID,
  LOCAL_LIBRARY_PAGE_SIZE,
} from "../sourceLibrary/booksLibraryQuery";

const LIBRARY_COVERS_PER_SHELF = 4;
const REVIEW_PREVIEW_COVERS = 4;

function useSavedCoverWarmup(covers: readonly string[]) {
  useEffect(() => {
    if (!covers.length) return;
    const queued = new AbortController();
    void (async () => {
      for (const uri of covers) {
        if (queued.signal.aborted) break;
        if (uri) await restoreWebCoverLease(uri, queued.signal);
      }
    })();
    return () => queued.abort();
  }, [covers]);
}

function SavedLibraryQueries({ idle }: { idle: boolean }) {
  const { locale } = useI18n();
  const { books, feeds } = useLibraryEntryWarmup({
    cache: getWebClientCache(),
    request: authFetch,
    locale,
    sourceId: BOOKS_LIBRARY_SOURCE_ID,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
    queryClient: getWebClientReadQueryClient(),
    podcastEnabled: idle,
  });
  const covers = useMemo(() => {
    if (!idle) return [];
    const items = [
      ...(books ?? []).slice(0, LIBRARY_COVERS_PER_SHELF),
      ...(feeds ?? []).slice(0, LIBRARY_COVERS_PER_SHELF),
    ];
    return [
      ...new Set(
        items.map(resolveListCoverImageUrl).filter((uri) => uri !== undefined),
      ),
    ];
  }, [books, feeds, idle]);
  useSavedCoverWarmup(covers);
  return null;
}

function SavedTabQueries({
  prepareReviewCovers,
}: {
  prepareReviewCovers: boolean;
}) {
  const { locale } = useI18n();
  const calendar = useStatisticsCalendar();
  const cache = getWebClientCache();
  const queryClient = getWebClientReadQueryClient();
  const directory = useReviewBrowseWarmup({
    cache,
    queryClient,
    browseView: isDesktopRuntime() ? "books" : "units",
    readingBrowseView: "books",
  });
  const covers = useMemo(() => {
    // A single source has no sidebar. Otherwise warm just the artwork already
    // used by the first All Sources tile, not an expanded directory window.
    if (!prepareReviewCovers || !directory || directory.total_count <= 1)
      return [];
    return [
      ...new Set(
        directory.items
          .flatMap((source) => (source.cover_url ? [source.cover_url] : []))
          .slice(0, REVIEW_PREVIEW_COVERS),
      ),
    ];
  }, [directory, prepareReviewCovers]);
  useSavedCoverWarmup(covers);
  usePerformanceStatsWarmup({
    cache,
    queryClient,
    request: authFetch,
    calendar,
    locale,
  });
  return null;
}

/** Reuse the pages' actual queries without acquiring new library material. */
export const SavedTabQueriesWarmup = memo(function SavedTabQueriesWarmup({
  homeUsable = true,
  prepareLibrary = false,
}: {
  homeUsable?: boolean;
  prepareLibrary?: boolean;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!homeUsable || ready) return;
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(() => setReady(true));
      return () => cancelIdleCallback(handle);
    }
    const handle = setTimeout(() => setReady(true), 0);
    return () => clearTimeout(handle);
  }, [homeUsable, ready]);
  const idle = homeUsable && ready;
  return (
    <>
      {prepareLibrary && <SavedLibraryQueries idle={idle} />}
      {idle && <SavedTabQueries prepareReviewCovers={prepareLibrary} />}
    </>
  );
});
