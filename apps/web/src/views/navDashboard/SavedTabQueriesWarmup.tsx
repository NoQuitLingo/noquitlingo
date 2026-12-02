import { memo, useEffect, useMemo, useState } from "react";
import {
  useLibraryEntryWarmup,
  usePerformanceStatsWarmup,
  useReviewBrowseWarmup,
  useStatisticsCalendar,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch } from "../../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { restoreWebCoverLease } from "../../lib/webCoverWarmup";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import {
  BOOKS_LIBRARY_SOURCE_ID,
  LOCAL_LIBRARY_PAGE_SIZE,
} from "../sourceLibrary/booksLibraryQuery";

const LIBRARY_COVERS_PER_SHELF = 4;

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
    return [...new Set(items.map(resolveListCoverImageUrl))];
  }, [books, feeds, idle]);
  useEffect(() => {
    let active = true;
    void (async () => {
      for (const uri of covers) {
        if (!active) break;
        if (uri) await restoreWebCoverLease(uri);
      }
    })();
    return () => {
      active = false;
    };
  }, [covers]);
  return null;
}

function SavedTabQueries() {
  const { locale } = useI18n();
  const calendar = useStatisticsCalendar();
  const cache = getWebClientCache();
  const queryClient = getWebClientReadQueryClient();
  useReviewBrowseWarmup({ cache, queryClient, readingBrowseView: "books" });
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
      {idle && <SavedTabQueries />}
    </>
  );
});
