import { playMobileHaptic } from "../../../lib/mobileHaptics";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "expo-router";
import {
  authFetch,
  audiobookApi,
  authService,
  type AudiobookLibraryItem,
} from "@noquitlingo/api";
import {
  buildLibraryCatalogCollectionOptions,
  libraryCatalogItemMatchesCollection,
  matchesLibraryCatalogSearch,
  supportsLibraryCollectionOrganizer,
  useAudiobookLibraryReadModel,
  useLibraryCollectionsReadModel,
  useLibraryEntryRemoval,
} from "@noquitlingo/shared";
import { useCurrentUser } from "@noquitlingo/store";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@noquitlingo/i18n/react";
import { message } from "@noquitlingo/i18n";

import { confirmNativeDialog } from "../../../components/ui/nativeDialog";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { useManualRefresh } from "../../../hooks/useManualRefresh";
import { mobileRoutes } from "../../../navigation/routes";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { BookCoverAnimationProvider } from "../../../components/library/BookCoverAnimation";
import { LibraryCollectionFilter } from "../../../components/library/LibraryCollectionFilter";
import { LibraryEntryRemovalSheet } from "../../../components/library/LibraryEntryRemovalSheet";
import { useMobileContentUploadActions } from "../../content-upload/MobileContentUploadProvider";
import { LibraryCollectionOrganizer } from "../../sources/screens/LibraryCollectionOrganizer";
import { resolveSourceListCoverUrl } from "../../sources/sourceCoverUrl";
import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "./AudiobookLibraryParts";
import { AudiobookAddSheet } from "./AudiobookAddSheet";
import { subscribeMobileAudiobookDownloads } from "../../../services/AudiobookDownloadService";
import { audiobookPlaybackService } from "../../../services/AudiobookPlaybackService";
import { startAudiobookListening } from "../startAudiobookListening";
import { useAudiobookPlayback } from "../useAudiobookPlayback";
import { audiobookDownloadsQueryOptions } from "../audiobookOfflineQueries";

const AUDIOBOOK_COLLECTION_SOURCE_ID = "builtin:audiobook:local";

type AudiobookTabScreenProps = {
  embeddedInLibraryPager?: boolean;
};

export default function AudiobookTabScreen(
  props: AudiobookTabScreenProps = {},
) {
  return (
    <BookCoverAnimationProvider>
      <AudiobookTabContent {...props} />
    </BookCoverAnimationProvider>
  );
}

function AudiobookTabContent({
  embeddedInLibraryPager = false,
}: AudiobookTabScreenProps) {
  const router = useRouter();
  const { locale } = useI18n();
  const { chooseFiles } = useMobileContentUploadActions();
  const user = useCurrentUser();
  const playback = useAudiobookPlayback();
  const cache = getMobileClientCache();
  const accountScopeKey = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getScope(), [cache]),
    useCallback(() => cache.getScope(), [cache]),
  );
  const accountScopeKeyRef = useRef(accountScopeKey);
  const [activeCollectionKey, setActiveCollectionKey] = useState<string | null>(
    null,
  );
  const [addVisible, setAddVisible] = useState(false);
  const [collectionFilterResetVersion, setCollectionFilterResetVersion] =
    useState(0);
  const [downloadGeneration, setDownloadGeneration] = useState(0);
  const [librarySearchQuery, setLibrarySearchQuery] = useState("");
  const [menuBookId, setMenuBookId] = useState<string | null>(null);
  const [resolvingBookId, setResolvingBookId] = useState<string | null>(null);
  const playIntentRef = useRef(0);
  const unsubscribeFlightRef = useRef<object | null>(null);
  const { data, actions } = useAudiobookLibraryReadModel({
    cache,
    request: authFetch,
    locale,
  });
  const removal = useLibraryEntryRemoval({
    cache,
    onRemoved: (target) =>
      showNativeNotice({
        message: message("content:libraryRemoval.success", {
          title: target.title,
        }),
        tone: "success",
      }),
    onFailure: (error) =>
      reportMobileActionFailure(error, {
        operation: "library.audiobook.remove",
      }),
  });
  const requestRemoval = useCallback(
    (book: AudiobookLibraryItem) => {
      if (
        typeof book.id !== "string" ||
        !book.id.trim() ||
        (book.source_kind !== "operator" && book.source_kind !== "managed") ||
        !data.books.some(
          (serverBook) =>
            serverBook.id === book.id &&
            serverBook.source_kind === book.source_kind,
        )
      )
        return;
      setMenuBookId(null);
      removal.actions.request({
        kind: "audiobook",
        itemId: book.id,
        title: book.title,
      });
    },
    [data.books, removal.actions.request],
  );
  const collections = useLibraryCollectionsReadModel({
    cache,
    request: authFetch,
    locale,
    sourceId: AUDIOBOOK_COLLECTION_SOURCE_ID,
  });
  const downloads = useQuery(
    audiobookDownloadsQueryOptions(undefined, downloadGeneration),
  );

  useEffect(
    () =>
      subscribeMobileAudiobookDownloads(() => {
        setDownloadGeneration((value) => value + 1);
      }),
    [],
  );

  useEffect(
    () => () => {
      playIntentRef.current += 1;
      unsubscribeFlightRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (accountScopeKeyRef.current === accountScopeKey) return;
    accountScopeKeyRef.current = accountScopeKey;
    playIntentRef.current += 1;
    unsubscribeFlightRef.current = null;
    setActiveCollectionKey(null);
    setAddVisible(false);
    setCollectionFilterResetVersion((version) => version + 1);
    setLibrarySearchQuery("");
    setMenuBookId(null);
    setResolvingBookId(null);
  }, [accountScopeKey]);

  const books = useMemo(() => {
    const byId = new Map(data.books.map((book) => [book.id, book]));
    const grouped = new Map<string, NonNullable<typeof downloads.data>>();
    for (const record of downloads.data ?? []) {
      const records = grouped.get(record.parentId) ?? [];
      records.push(record);
      grouped.set(record.parentId, records);
    }
    for (const [bookId, records] of grouped) {
      const first = records[0];
      if (!first) continue;
      const retainedCover = records.find(
        (record) => record.artworkStorageRef,
      )?.artworkStorageRef;
      const existing = byId.get(bookId);
      if (existing) {
        byId.set(bookId, {
          ...existing,
          cover_image_url: existing.cover_image_url || retainedCover || null,
          track_count:
            existing.track_count || first.chapterCount || records.length,
        });
        continue;
      }
      const retained: AudiobookLibraryItem = {
        id: bookId,
        title: first.parentTitle,
        author: first.creator ?? null,
        description: null,
        cover_image_url: retainedCover ?? null,
        track_count: first.chapterCount ?? records.length,
        transcript_status: records.every((record) => record.transcript)
          ? "completed"
          : "none",
        subscribed: false,
        feed_id: null,
        source_kind: "rss",
        provenance_label: "RSS",
      };
      byId.set(bookId, retained);
    }
    return [...byId.values()];
  }, [data.books, downloads.data]);

  const collectionSource = collections.data.source;
  const collectionOptions = useMemo(
    () => buildLibraryCatalogCollectionOptions(collectionSource),
    [collectionSource],
  );
  const activeCollection = activeCollectionKey
    ? (collectionOptions.find(
        (collection) => collection.key === activeCollectionKey,
      ) ?? null)
    : null;
  const collectionFilteredBooks = useMemo(
    () =>
      activeCollection
        ? books.filter(
            (book) =>
              book.source_kind !== "rss" &&
              libraryCatalogItemMatchesCollection(book.id, activeCollection),
          )
        : books,
    [activeCollection, books],
  );
  const visibleBooks = useMemo(
    () =>
      collectionFilteredBooks.filter((book) =>
        matchesLibraryCatalogSearch({
          fields: [
            book.title,
            book.author,
            book.description,
            book.publisher,
            book.provenance_label,
          ],
          locale,
          query: librarySearchQuery,
        }),
      ),
    [collectionFilteredBooks, librarySearchQuery, locale],
  );
  const catalogComplete =
    data.coverage === "complete" && downloads.data !== undefined;
  const acquiring = data.isLoading || data.isRefreshing || downloads.isLoading;
  const organizerSource =
    collectionSource &&
    supportsLibraryCollectionOrganizer(collectionSource) &&
    (collectionSource.item_count ?? collectionSource.items.length) > 0
      ? collectionSource
      : null;

  useEffect(() => {
    if (!activeCollectionKey || !collections.data.hasDirectory) return;
    if (
      !collectionOptions.some(
        (collection) => collection.key === activeCollectionKey,
      )
    ) {
      setActiveCollectionKey(null);
    }
  }, [activeCollectionKey, collectionOptions, collections.data.hasDirectory]);

  const refreshLibrary = actions.refresh;
  const refreshCollections = collections.actions.refresh;
  const refreshAll = useCallback(
    () => Promise.all([refreshLibrary(), refreshCollections()]),
    [refreshCollections, refreshLibrary],
  );
  const error = data.failure;
  const manualRefresh = useManualRefresh(refreshAll, cache.getScope(), () =>
    showRefreshNotice(message("common:refreshFailures.library")),
  );

  const handleCollectionsApplied = useCallback(async () => {
    setActiveCollectionKey(null);
    setLibrarySearchQuery("");
    setCollectionFilterResetVersion((version) => version + 1);
    await refreshCollections();
  }, [refreshCollections]);

  const clearFilters = useCallback(() => {
    setActiveCollectionKey(null);
    setLibrarySearchQuery("");
  }, []);

  useEffect(() => {
    if (!error) return;
    reportMobileActionFailure(error, {
      operation: "audiobook.library.load",
    });
  }, [error]);

  const playBook = useCallback(
    async (book: AudiobookLibraryItem, toggleIfActive = true) => {
      setMenuBookId(null);
      const active = playback.activeBookId === book.id;
      if (active) {
        if (
          toggleIfActive &&
          (playback.isAudioPlaying || playback.isAudioBuffering)
        ) {
          await audiobookPlaybackService.pause();
          return;
        }
        if (!playback.isAudioPlaying && !playback.isAudioBuffering)
          await audiobookPlaybackService.resume();
        router.push(mobileRoutes.audiobookNowPlaying(book.id) as never);
        return;
      }

      const intent = ++playIntentRef.current;
      const runtimeCurrent = authService.captureRuntimeGuard();
      setResolvingBookId(book.id);
      try {
        await startAudiobookListening({
          bookId: book.id,
          playbackRate: playback.playbackRate,
          isCurrent: () => intent === playIntentRef.current && runtimeCurrent(),
        });
        if (intent !== playIntentRef.current || !runtimeCurrent()) return;
        router.push(mobileRoutes.audiobookNowPlaying(book.id) as never);
      } catch (playError) {
        if (intent !== playIntentRef.current || !runtimeCurrent()) return;
        reportMobileActionFailure(playError, {
          operation: "audiobook.library.play",
        });
        showNativeNotice({
          message: message("player:errors.playAudio"),
          tone: "warning",
          dedupeKey: `audiobook-play-${book.id}`,
        });
      } finally {
        if (intent === playIntentRef.current) setResolvingBookId(null);
      }
    },
    [playback, router],
  );

  const requestUnsubscribe = useCallback(
    async (book: AudiobookLibraryItem) => {
      if (!book.feed_id || unsubscribeFlightRef.current) return;
      setMenuBookId(null);
      const confirmed = await confirmNativeDialog({
        title: message("content:audiobook.unsubscribeA11y", {
          title: book.title,
        }),
        message: message("content:audiobook.unsubscribeRetainsDownloads"),
        confirmLabel: message("content:audiobook.confirmUnsubscribe"),
        cancelLabel: message("common:actions.cancel"),
        role: "destructive",
        coverUri: resolveSourceListCoverUrl(book),
        dedupeKey: `audiobook-unsubscribe-${book.feed_id}`,
      });
      if (!confirmed || unsubscribeFlightRef.current) return;

      const flight = {};
      const runtimeCurrent = authService.captureRuntimeGuard();
      unsubscribeFlightRef.current = flight;
      try {
        await audiobookApi.unsubscribeFeed(book.feed_id);
        if (!runtimeCurrent() || unsubscribeFlightRef.current !== flight)
          return;
        playMobileHaptic("selection", runtimeCurrent);
        showNativeNotice({
          message: message("content:audiobook.unsubscribed", {
            title: book.title,
          }),
          tone: "success",
          dedupeKey: `audiobook-unsubscribed-${book.feed_id}`,
        });
        await actions.refresh();
      } catch (unsubscribeError) {
        if (!runtimeCurrent() || unsubscribeFlightRef.current !== flight)
          return;
        playMobileHaptic("error", runtimeCurrent);
        reportMobileActionFailure(unsubscribeError, {
          operation: "audiobook.library.unsubscribe",
        });
        showNativeNotice({
          message: message("content:audiobook.unsubscribeFailedNotice"),
          tone: "warning",
          dedupeKey: `audiobook-unsubscribe-failed-${book.feed_id}`,
        });
      } finally {
        if (unsubscribeFlightRef.current === flight) {
          unsubscribeFlightRef.current = null;
        }
      }
    },
    [actions],
  );

  const removalId = removal.data.selection?.target.itemId;
  const removalBook = removalId
    ? books.find((book) => book.id === removalId)
    : undefined;
  const coverUri = removalBook && resolveSourceListCoverUrl(removalBook);
  const removalSheet = (
    <LibraryEntryRemovalSheet
      {...removal}
      cover={coverUri ? { uri: coverUri } : undefined}
    />
  );

  if (
    books.length === 0 &&
    ((data.isLoading && !data.hasContent) || downloads.isLoading)
  ) {
    return (
      <>
        <AudiobookLibraryLoadingState
          embeddedInLibraryPager={embeddedInLibraryPager}
        />
        {removalSheet}
      </>
    );
  }

  // An admitted empty catalog is usable content too. A failed refresh must
  // not replace it with an unavailable screen after account re-entry.
  if (error && !data.hasContent && books.length === 0) {
    return (
      <>
        <AudiobookLibraryErrorState
          embeddedInLibraryPager={embeddedInLibraryPager}
          onRetry={() => void manualRefresh.refresh()}
        />
        {removalSheet}
      </>
    );
  }

  return (
    <>
      <AudiobookLibraryContent
        books={visibleBooks}
        loadingResults={!catalogComplete && acquiring}
        resultsUnavailable={!catalogComplete && !acquiring}
        embeddedInLibraryPager={embeddedInLibraryPager}
        collectionFilter={
          <LibraryCollectionFilter
            action={
              organizerSource ? (
                <LibraryCollectionOrganizer
                  key={organizerSource.source_id}
                  onApplied={handleCollectionsApplied}
                  source={organizerSource}
                />
              ) : undefined
            }
            activeCollectionKey={activeCollectionKey}
            itemCount={catalogComplete ? books.length : null}
            onSelect={setActiveCollectionKey}
            options={collectionOptions}
            resetVersion={collectionFilterResetVersion}
          />
        }
        menuBookId={menuBookId}
        onAddAudiobook={user ? () => setAddVisible(true) : undefined}
        onClearFilters={clearFilters}
        onOpenBook={(book) => void playBook(book, false)}
        onPlayBook={(book) => void playBook(book)}
        onRefresh={() => void manualRefresh.refresh()}
        onRequestUnsubscribe={(book) => void requestUnsubscribe(book)}
        onRequestRemove={requestRemoval}
        onSearchQueryChange={setLibrarySearchQuery}
        onToggleMenu={setMenuBookId}
        playingBookId={playback.isAudioPlaying ? playback.activeBookId : null}
        refreshing={manualRefresh.refreshing}
        resolvingBookId={resolvingBookId}
        searchQuery={librarySearchQuery}
        unfilteredBookCount={books.length}
      />
      {removalSheet}
      <AudiobookAddSheet
        visible={addVisible}
        onAddFile={user ? () => chooseFiles("audiobook") : undefined}
        onClose={() => setAddVisible(false)}
        onSubscribed={() => {
          // Accepted subscription data remains owned by the local model. This
          // follow-up notification may retire while an account is switching.
          void actions.refresh().catch(() => undefined);
        }}
      />
    </>
  );
}
