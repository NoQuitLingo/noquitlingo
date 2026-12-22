import { useEffect, useMemo } from "react";
import { useIsFocused } from "expo-router";
import { useWindowDimensions } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { authFetch } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { useLibraryEntryWarmup } from "@noquitlingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import { restoreMobileCoverLease } from "../../lib/mobileCoverWarmup";
import { resolveAssetUrl } from "../../utils/navHelpers";
import {
  getPodcastFeedAccessCounts,
  sortPodcastFeedsByAccessCount,
} from "../../utils/podcastFeedAccess";
import {
  filterRecentlyPlayedItems,
  resolvePodcastArtworkImageUrl,
} from "../podcast/podcastHomeHelpers";
import { resolveSourceListCoverUrl } from "../sources/sourceCoverUrl";
import {
  BOOKS_LIBRARY_SOURCE_ID,
  LOCAL_LIBRARY_PAGE_SIZE,
} from "../sources/booksLibraryQuery";

/** Local-only restoration after Home's account admission, never during auth. */
export function SavedLibraryEntryWarmup() {
  const { locale } = useI18n();
  const focused = useIsFocused();
  const { width } = useWindowDimensions();
  const scopeKey = useActiveMobilePersistenceScopeKey();
  const saved = useLibraryEntryWarmup({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
    sourceId: BOOKS_LIBRARY_SOURCE_ID,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
  });
  // Share the Library screen's scoped ordering query rather than guessing which
  // feeds the user will see. Reading counts never records a feed access.
  const counts = useQuery({
    queryKey: ["podcast", scopeKey, "access-counts"],
    queryFn: getPodcastFeedAccessCounts,
    enabled: Boolean(scopeKey),
    staleTime: Infinity,
  });
  const uris = useMemo(() => {
    const books = (saved.books ?? [])
      .slice(0, 4)
      .map((item) => resolveSourceListCoverUrl(item));
    const feeds = counts.data
      ? sortPodcastFeedsByAccessCount(saved.feeds ?? [], counts.data)
          // Include the next grid row even when only part of its artwork is visible.
          .slice(0, 4)
          .map((feed) => resolvePodcastArtworkImageUrl(feed, resolveAssetUrl))
      : [];
    const visibleContinue = Math.max(1, Math.ceil((width - 32) / 140));
    const recent = filterRecentlyPlayedItems(saved.recentlyPlayed ?? [])
      .slice(0, Math.min(6, visibleContinue))
      .map(
        ({ episode, feed }) =>
          resolvePodcastArtworkImageUrl(episode, resolveAssetUrl) ??
          resolvePodcastArtworkImageUrl(feed, resolveAssetUrl),
      );
    return [...new Set([...books, ...feeds, ...recent])].filter(
      (uri): uri is string => Boolean(uri && /^https?:\/\//i.test(uri)),
    );
  }, [saved.books, saved.feeds, saved.recentlyPlayed, counts.data, width]);
  useEffect(() => {
    if (!focused) return;
    const controller = new AbortController();
    // Stop admitting new files on blur. The cache owns the current bounded
    // restoration so a foreground cover can join it without starting a sweep.
    void (async () => {
      for (const uri of uris) {
        if (controller.signal.aborted) return;
        await restoreMobileCoverLease(uri, controller.signal);
      }
    })();
    return () => controller.abort();
  }, [focused, uris]);
  return null;
}
