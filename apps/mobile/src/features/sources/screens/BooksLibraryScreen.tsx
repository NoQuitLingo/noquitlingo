import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  getLocalDataRuntime,
  libraryPageLocalResource,
  resolveLocalSourceOpenTarget,
} from "@lumoralingo/shared/local-data";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { useFocusEffect, useRouter } from "expo-router";
import {
  type SourceShelfItem,
  sourcesApi,
  authFetch,
  authService,
  subscribeContentUploadBatchCompletions,
} from "@lumoralingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  assertReadRefreshSucceeded,
  supportsLibraryCollectionOrganizer,
  useSourceLibraryReadModel,
  useSourceShelfSearch,
  type SourceShelfSearchRequest,
  useLibraryEntryRemoval,
} from "@lumoralingo/shared";
import {
  libraryActivity,
  useActivitySource,
  type ActivityContributionV1,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import { getMobileClientCache } from "../../../lib/mobileClientCache";

import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { createPollingGate } from "../../../utils/pollingGate";
import { refreshMobileLibraryIndex } from "../../../currentActivity/mobileLibraryIndexActivity";
import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { LibraryCategoryNav } from "../../../components/library/LibraryCategoryNav";
import { LibraryEntryRemovalSheet } from "../../../components/library/LibraryEntryRemovalSheet";
import { MobileLibraryToolbar } from "../../../components/library/MobileLibraryToolbar";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { useProtectedImageAuthToken } from "../../../hooks/useProtectedImageAuthToken";
import { LibraryCollectionOrganizer } from "./LibraryCollectionOrganizer";
import { LibraryCollectionFilter } from "../../../components/library/LibraryCollectionFilter";
import { SourceShelfGrid } from "./SourceShelfGrid";
import { styles } from "./SourcesScreen.styles";
import {
  type LibraryCollectionOption,
  formatShelfSearchNoun,
  isReadingIndexPending,
  isReadingModeBlockedByIndex,
  libraryCollectionMatchesItem,
} from "./SourcesScreen.helpers";
import {
  EmptySourcesPrompt,
  SourcesBackButton,
  SourcesMessageBanner,
} from "./SourcesScreenParts";
import { useMobileContentUploadActions } from "../../content-upload/MobileContentUploadProvider";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { BookModeOverlay } from "../components/BookModeOverlay";
import {
  BOOK_MODE_FRAME_SPIKE,
  BookModeFrameSpikeLauncher,
} from "../components/BookModeFrame.spike";
import {
  getBookCoverIdentity,
  type BookCoverAnchor,
} from "../components/bookModeLayout";
import {
  focusBookControl,
  type BookCoverRegistry,
} from "../components/bookCoverAnchor";
import { markStartupPhase } from "../../diagnostics/startupTimeline";

const LOCAL_LIBRARY_PAGE_SIZE = 36;
const BOOKS_LIBRARY_SOURCE_ID = "builtin:reading:local";

function toLibraryItemActivityResource(
  item: SourceShelfItem,
  mode?: string,
): ActivityResourceRef {
  const normalizedMode = (
    mode ||
    item.item_type ||
    "library_item"
  ).toLowerCase();
  const type = normalizedMode.includes("pdf")
    ? "pdf"
    : normalizedMode.includes("comic") || normalizedMode.includes("visual")
      ? "comic"
      : normalizedMode.includes("audio")
        ? "audiobook"
        : normalizedMode.includes("reading") || normalizedMode.includes("epub")
          ? "article"
          : "library_item";
  return {
    type,
    id: item.item_id,
    title: item.title,
  };
}

type BooksShelfSessionState = {
  accountScopeKey: string;
  activeLibraryCollectionKey: string | null;
  scrollOffset: number;
};

let booksShelfSessionState: BooksShelfSessionState | null = null;

export const resetBooksLibraryScreenShelfSession = () => {
  booksShelfSessionState = null;
};

export const setBooksLibraryScreenShelfSessionForTest = (
  state: BooksShelfSessionState | null,
) => {
  booksShelfSessionState = state;
};

const isPdfShelfItem = (item: SourceShelfItem) =>
  item.source_format?.trim().toLowerCase() === "pdf";

const READING_INDEX_POLL_MS = 3000;
const READING_INDEX_REFRESH_POLL_WINDOW_MS = 15000;

type BookOverlaySession = {
  id: number;
  admission: ReturnType<
    ReturnType<typeof getMobileClientCache>["getAdmission"]
  >;
  shelfIdentity: string;
  selectedItemId: number;
  snapshot: SourceShelfItem;
  origin?: BookCoverAnchor;
  runtimeCurrent: () => boolean;
  phase: "open" | "resolving" | "closing";
  exit: "return" | "fade";
  pendingMode: string | null;
  error: MessageDescriptor | null;
};

export function BooksLibraryScreen({
  activeInLibraryPager = true,
  embeddedInLibraryPager = false,
  hideBack = false,
}: {
  activeInLibraryPager?: boolean;
  embeddedInLibraryPager?: boolean;
  hideBack?: boolean;
} = {}) {
  const themedStyles = useThemedStyles(styles);
  const { surfaces } = useMobileTheme();
  const { locale, t } = useI18n();
  const router = useRouter();
  const cache = getMobileClientCache();
  const { chooseFiles: chooseContentUploadFiles } =
    useMobileContentUploadActions();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
  );
  const accountScopeKey = admission.scope;
  const initialShelfSessionRef = useRef(
    booksShelfSessionState?.accountScopeKey === accountScopeKey
      ? booksShelfSessionState
      : null,
  );
  const accountScopeKeyRef = useRef(accountScopeKey);
  const [activeLibraryCollectionKey, setActiveLibraryCollectionKey] = useState<
    string | null
  >(() => initialShelfSessionRef.current?.activeLibraryCollectionKey ?? null);
  const [menuItemId, setMenuItemId] = useState<number | null>(null);
  const [overlaySession, setOverlaySession] =
    useState<BookOverlaySession | null>(null);
  const sessionRef = useRef<BookOverlaySession | null>(null);
  const nextSessionId = useRef(0);
  const openingIntent = useRef(0);
  const pendingNavigation = useRef<{
    isCurrent: () => boolean;
    commit: () => void;
  } | null>(null);
  const coverRegistry = useRef<BookCoverRegistry>(null);
  const libraryHeading = useRef<Text>(null);
  const [hiddenCover, setHiddenCover] = useState<{
    sessionId: number;
    identity: string;
  } | null>(null);
  const publishSession = useCallback((next: BookOverlaySession | null) => {
    sessionRef.current = next;
    setOverlaySession(next);
  }, []);
  const disposeOverlay = useCallback(() => {
    openingIntent.current += 1;
    pendingNavigation.current = null;
    publishSession(null);
    setHiddenCover(null);
    setMenuItemId(null);
  }, [publishSession]);
  const removalDetailRef = useRef<{ itemId: string; itemDbId: number } | null>(
    null,
  );
  const [shelfSearchQuery, setShelfSearchQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const shelfRefreshFlight = useRef<object | null>(null);
  useEffect(
    () => () => {
      shelfRefreshFlight.current = null;
    },
    [],
  );
  const library = useSourceLibraryReadModel({
    cache,
    request: authFetch,
    locale,
    sourceId: BOOKS_LIBRARY_SOURCE_ID,
    collectionKey: activeLibraryCollectionKey,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
  });
  const {
    sources,
    isLoading: loading,
    isLoadingMore: loadingMoreShelf,
  } = library.data;
  const refreshLibrary = library.actions.refresh;
  const refreshShelf = library.actions.refreshShelf;
  const [isSourceScreenFocused, setIsSourceScreenFocused] = useState(false);
  const [indexRefreshPollUntil, setIndexRefreshPollUntil] = useState<
    number | null
  >(null);
  const [indexStatusProbeComplete, setIndexStatusProbeComplete] =
    useState(false);
  const indexRefreshPollUntilRef = useRef<number | null>(null);
  const runIndexPoll = useMemo(createPollingGate, []);
  const hasPendingReadingIndexesRef = useRef(false);
  const [message, setMessage] = useState<MessageDescriptor | null>(null);
  const [
    libraryCollectionFilterResetVersion,
    setLibraryCollectionFilterResetVersion,
  ] = useState(0);
  const { accessToken: imageAuthToken, syncAccessToken: syncImageAuthToken } =
    useProtectedImageAuthToken();
  const shelfScrollOffsetRef = useRef(
    initialShelfSessionRef.current?.scrollOffset ?? 0,
  );
  useEffect(() => {
    markStartupPhase("books-route-mount");
  }, []);
  useEffect(() => {
    if (activeInLibraryPager) trackScreenView("library_books");
  }, [activeInLibraryPager]);

  useFocusEffect(
    useCallback(() => {
      if (!activeInLibraryPager) {
        setIsSourceScreenFocused(false);
        return;
      }
      markStartupPhase("books-focus", false);
      setIsSourceScreenFocused(true);
      void syncImageAuthToken();
      return () => {
        setIsSourceScreenFocused(false);
        disposeOverlay();
      };
    }, [activeInLibraryPager, disposeOverlay, syncImageAuthToken]),
  );

  const loadData = useCallback(
    async (mode: "initial" | "refresh" | "silent" = "initial") => {
      // Index-status polling is not a user's Retry. The transient state-hint
      // failure is separate from shelf failures; preserve either until explicit
      // recovery instead of forcing all reads again every three seconds.
      if (
        mode === "silent" &&
        (library.data.failure || library.data.stateFailure)
      )
        return;
      if (mode !== "silent") setMessage(null);
      return refreshLibrary();
    },
    [refreshLibrary, library.data.failure, library.data.stateFailure],
  );
  const loadDataRef = useRef(loadData);
  useEffect(() => {
    loadDataRef.current = loadData;
  }, [loadData]);

  useEffect(
    () =>
      subscribeContentUploadBatchCompletions((event) => {
        if (!accountScopeKey || event.scope !== accountScopeKey) return;
        // The first upload can create this account's source membership. A page
        // alone cannot override an admitted empty directory; refresh both.
        void refreshLibrary().catch(() => undefined);
      }),
    [accountScopeKey, refreshLibrary],
  );

  useEffect(() => {
    if (accountScopeKeyRef.current === accountScopeKey) return;

    accountScopeKeyRef.current = accountScopeKey;
    booksShelfSessionState = null;
    shelfScrollOffsetRef.current = 0;
    indexRefreshPollUntilRef.current = null;
    hasPendingReadingIndexesRef.current = false;
    setActiveLibraryCollectionKey(null);
    disposeOverlay();
    setShelfSearchQuery("");
    setMessage(null);
    setIndexRefreshPollUntil(null);
    setIndexStatusProbeComplete(false);
    setLibraryCollectionFilterResetVersion((current) => current + 1);
    setRefreshing(false);
  }, [accountScopeKey, disposeOverlay]);

  useEffect(() => {
    if (!accountScopeKey || accountScopeKeyRef.current !== accountScopeKey)
      return;
    // Navigation preferences only. The scoped, expiring read cache owns books.
    booksShelfSessionState = {
      accountScopeKey,
      activeLibraryCollectionKey,
      scrollOffset: shelfScrollOffsetRef.current,
    };
  }, [accountScopeKey, activeLibraryCollectionKey]);

  const activeSource = useMemo(
    () =>
      sources.find((source) => source.source_id === BOOKS_LIBRARY_SOURCE_ID) ??
      null,
    [sources],
  );

  const libraryCollectionOptions = useMemo<LibraryCollectionOption[]>(() => {
    return (activeSource?.library_collections ?? [])
      .filter((collection) => collection.item_count > 0)
      .sort(
        (left, right) =>
          Number(left.collection_key === "system:unclassified") -
          Number(right.collection_key === "system:unclassified"),
      )
      .map((collection) => ({
        count: collection.item_count,
        key: collection.collection_key,
        label: collection.title,
        matchRules: collection.match_rules,
        summary: collection.summary,
      }));
  }, [activeSource]);

  const activeCollection = activeLibraryCollectionKey
    ? (libraryCollectionOptions.find(
        (option) => option.key === activeLibraryCollectionKey,
      ) ?? null)
    : null;

  const collectionFilteredItems = useMemo(() => {
    const items = activeSource?.items ?? [];
    return activeCollection
      ? items.filter((item) =>
          libraryCollectionMatchesItem(item, activeCollection),
        )
      : items;
  }, [activeCollection, activeSource]);

  const searchCommittedShelf = useCallback(
    async (request: SourceShelfSearchRequest) => {
      const runtime = getLocalDataRuntime(cache);
      if (!runtime) throw new CacheReadError("unavailable");
      const resource = libraryPageLocalResource(authFetch, {
        sourceId: request.sourceId,
        collectionKey: request.collectionKey,
        locale,
        limit: request.itemsOffset + request.itemsLimit,
        search: request.searchQuery,
      });
      const saved = await resource.read(await runtime.context());
      const source = saved.data?.source;
      if (!source) throw new CacheReadError("unavailable");
      return {
        sources: [
          {
            ...source,
            items: source.items.slice(request.itemsOffset),
            items_offset: request.itemsOffset,
            items_limit: request.itemsLimit,
            has_more_items: saved.data?.hasMoreLocal ?? false,
          },
        ],
      };
    },
    [cache, locale],
  );
  const shelfSearch = useSourceShelfSearch({
    cache,
    collectionKey: activeLibraryCollectionKey,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
    query: shelfSearchQuery,
    search: searchCommittedShelf,
    sourceId: BOOKS_LIBRARY_SOURCE_ID,
  });
  const filteredItems = shelfSearch.data.isActive
    ? shelfSearch.data.items
    : collectionFilteredItems;

  const hasShelfMetadata = filteredItems.length > 0;
  useEffect(() => {
    if (hasShelfMetadata) markStartupPhase("books-metadata-admitted");
  }, [hasShelfMetadata]);
  useEffect(() => {
    if (hasShelfMetadata && isSourceScreenFocused)
      markStartupPhase("books-metadata-commit", false);
  }, [hasShelfMetadata, isSourceScreenFocused]);

  const aiOrganizerSource =
    activeSource &&
    supportsLibraryCollectionOrganizer(activeSource) &&
    (activeSource.item_count ?? activeSource.items.length) > 0
      ? activeSource
      : null;

  const hasPendingReadingIndexes = useMemo(
    () =>
      sources.some(
        (source) =>
          source.source_type === "reading" &&
          source.items.some((item) => isReadingIndexPending(item)),
      ),
    [sources],
  );
  hasPendingReadingIndexesRef.current = hasPendingReadingIndexes;
  indexRefreshPollUntilRef.current = indexRefreshPollUntil;
  const shouldPollReadingIndex =
    isSourceScreenFocused &&
    (!indexStatusProbeComplete || indexRefreshPollUntil != null);
  const overlayShelfIdentity = JSON.stringify([
    BOOKS_LIBRARY_SOURCE_ID,
    activeLibraryCollectionKey,
    shelfSearchQuery.trim(),
  ]);
  useEffect(() => setMenuItemId(null), [overlayShelfIdentity]);
  // Admission identity fences A -> B -> A as well as ordinary account changes.
  // Effects clean up; they never authorize the stale account's first paint.
  const visibleSession =
    overlaySession &&
    overlaySession.admission === admission &&
    overlaySession.shelfIdentity === overlayShelfIdentity &&
    overlaySession.runtimeCurrent() &&
    isSourceScreenFocused &&
    activeInLibraryPager
      ? overlaySession
      : null;
  const selectedItem = visibleSession
    ? (filteredItems.find(
        (item) => item.item_db_id === visibleSession.selectedItemId,
      ) ?? null)
    : null;
  const latest = useRef({
    filteredItems,
    focused: isSourceScreenFocused && activeInLibraryPager,
    overlayShelfIdentity,
  });
  useLayoutEffect(() => {
    latest.current = {
      filteredItems,
      focused: isSourceScreenFocused && activeInLibraryPager,
      overlayShelfIdentity,
    };
  });
  const closeOverlay = useCallback(
    (exit: "return" | "fade" = "return") => {
      openingIntent.current += 1;
      pendingNavigation.current = null;
      const current = sessionRef.current;
      if (current && current.phase !== "closing")
        publishSession({
          ...current,
          phase: "closing",
          pendingMode: null,
          exit,
        });
    },
    [publishSession],
  );
  useLayoutEffect(() => {
    const current = sessionRef.current;
    if (
      current &&
      (!latest.current.focused ||
        current.admission !== admission ||
        current.shelfIdentity !== overlayShelfIdentity ||
        !current.runtimeCurrent())
    )
      disposeOverlay();
  }, [
    activeInLibraryPager,
    admission,
    disposeOverlay,
    isSourceScreenFocused,
    overlayShelfIdentity,
  ]);
  useEffect(
    () => () => {
      openingIntent.current += 1;
      pendingNavigation.current = null;
      sessionRef.current = null;
    },
    [],
  );
  const removal = useLibraryEntryRemoval({
    cache,
    onRemoved: (target) => {
      // Successful invalidation can withdraw selectedItem before this callback.
      // Keep the request-owned UI identity, but never close a newer detail.
      const detail = removalDetailRef.current;
      if (detail?.itemId === target.itemId) {
        if (sessionRef.current?.selectedItemId === detail.itemDbId)
          closeOverlay("fade");
        removalDetailRef.current = null;
      }
      showNativeNotice({
        message: describeMessage("content:libraryRemoval.success", {
          title: target.title,
        }),
        tone: "success",
      });
    },
    onFailure: (error) =>
      reportMobileActionFailure(error, { operation: "library.reading.remove" }),
  });
  const requestRemoval = useCallback(
    (item: SourceShelfItem) => {
      const currentItem = latest.current.filteredItems.find(
        (candidate) => candidate.item_db_id === item.item_db_id,
      );
      if (
        !latest.current.focused ||
        cache.getAdmission() !== admission ||
        removal.data.isRemoving ||
        removal.data.selection ||
        !currentItem ||
        currentItem.item_type !== "book" ||
        typeof currentItem.item_id !== "string" ||
        !currentItem.item_id.trim() ||
        currentItem.source_format?.trim().toLowerCase() === "plain_text"
      )
        return;
      setMenuItemId(null);
      removalDetailRef.current = {
        itemId: currentItem.item_id,
        itemDbId: currentItem.item_db_id,
      };
      removal.actions.request({
        kind: "reading",
        itemId: currentItem.item_id,
        title: currentItem.title,
      });
    },
    [
      admission,
      cache,
      removal.actions.request,
      removal.data.isRemoving,
      removal.data.selection,
    ],
  );
  const libraryActivityContribution =
    useMemo<ActivityContributionV1 | null>(() => {
      if (!activeSource) return null;
      const resource = selectedItem
        ? toLibraryItemActivityResource(selectedItem)
        : {
            type: "library_source",
            id: activeSource.source_id,
            title: activeSource.title,
          };
      return {
        id: "mobile:source-library",
        platform: "mobile",
        domain: "library",
        activity: selectedItem ? "viewing_library_item" : "browsing_library",
        title:
          selectedItem?.title ||
          activeSource.title ||
          t("sources:library.activityTitle"),
        priority: 40,
        updatedAt: new Date().toISOString(),
        resource,
        state: {
          type: "generic",
          kind: "source_library",
          data: {
            sourceType: activeSource.source_type,
            itemCount: filteredItems.length,
            collection: activeCollection?.label,
            searchActive: shelfSearch.data.isActive,
            selectedItem: Boolean(selectedItem),
          },
        },
      };
    }, [
      activeCollection?.label,
      activeSource,
      filteredItems.length,
      locale,
      selectedItem,
      shelfSearch.data.isActive,
      t,
    ]);

  useActivitySource(
    "mobile:source-library",
    isSourceScreenFocused && libraryActivityContribution
      ? {
          contribution: libraryActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${activeSource?.source_id || ""}:${activeCollection?.key || ""}:${selectedItem?.item_id || ""}:${shelfSearch.data.isActive ? "search" : "shelf"}`,
        }
      : null,
  );

  useEffect(() => {
    if (shelfSearch.data.error) {
      setMessage(
        getMobileActionFailureFeedback(
          shelfSearch.data.error,
          {
            titleDescriptor: describeMessage(
              "sources:library.errors.searchTitle",
            ),
            messageDescriptor: describeMessage(
              "sources:library.errors.searchMessage",
            ),
          },
          { operation: "source_library.search" },
        ).messageDescriptor,
      );
    }
  }, [shelfSearch.data.error]);

  useEffect(() => {
    if (
      visibleSession &&
      !selectedItem &&
      !removal.data.selection &&
      visibleSession.phase !== "closing"
    ) {
      closeOverlay("fade");
      showNativeNotice({
        message: describeMessage("sources:library.bookOverlay.unavailable"),
        tone: "info",
      });
    }
  }, [closeOverlay, removal.data.selection, selectedItem, visibleSession]);

  useEffect(() => {
    if (
      library.data.hasDirectory &&
      activeLibraryCollectionKey &&
      !libraryCollectionOptions.some(
        (option) => option.key === activeLibraryCollectionKey,
      )
    ) {
      setActiveLibraryCollectionKey(null);
    }
  }, [
    activeLibraryCollectionKey,
    library.data.hasDirectory,
    libraryCollectionOptions,
  ]);

  useEffect(() => {
    if (!accountScopeKey || !shouldPollReadingIndex) {
      return;
    }

    let cancelled = false;
    const pollReadingIndex = async () => {
      let status: string | null = null;
      let rerunRequested = false;
      try {
        const response = await sourcesApi.getContentIndexStatus({
          scope: "reading",
        });
        status = typeof response?.status === "string" ? response.status : null;
        rerunRequested = Boolean(response?.rerun_requested);
      } catch {
        // Keep the shelf refresh loop lightweight even if status polling fails.
      }
      if (cancelled) return;
      const shouldRefreshShelfAfterStatus =
        status === "running" ||
        rerunRequested ||
        hasPendingReadingIndexesRef.current ||
        indexRefreshPollUntilRef.current != null;
      if (shouldRefreshShelfAfterStatus) {
        await loadDataRef.current("silent");
        if (cancelled) return;
      }
      if (status === "running" || rerunRequested) {
        const nextPollUntil = Date.now() + READING_INDEX_REFRESH_POLL_WINDOW_MS;
        indexRefreshPollUntilRef.current = nextPollUntil;
        setIndexRefreshPollUntil(nextPollUntil);
        setIndexStatusProbeComplete(true);
        return;
      }
      setIndexStatusProbeComplete(true);
      const pollUntil = indexRefreshPollUntilRef.current;
      if (pollUntil != null && Date.now() >= pollUntil) {
        indexRefreshPollUntilRef.current = null;
        setIndexRefreshPollUntil(null);
      }
    };

    void runIndexPoll(pollReadingIndex);
    const timer = setInterval(() => {
      void runIndexPoll(pollReadingIndex);
    }, READING_INDEX_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [accountScopeKey, runIndexPoll, shouldPollReadingIndex]);

  const handleSelectLibraryCollection = useCallback(
    (collectionKey: string | null) => {
      shelfScrollOffsetRef.current = 0;
      setActiveLibraryCollectionKey(collectionKey);
      disposeOverlay();
    },
    [disposeOverlay],
  );

  const handleLoadMoreShelfItems = useCallback(() => {
    if (shelfSearch.data.isActive) {
      void shelfSearch.actions.loadMore();
      return;
    }
    void library.actions.loadMore();
  }, [
    library.actions.loadMore,
    shelfSearch.actions,
    shelfSearch.data.isActive,
  ]);

  const handleShelfScrollOffsetChange = useCallback(
    (offsetY: number) => {
      shelfScrollOffsetRef.current = offsetY;
      if (booksShelfSessionState?.accountScopeKey === cache.getScope()) {
        booksShelfSessionState = {
          ...booksShelfSessionState,
          scrollOffset: offsetY,
        };
      }
    },
    [cache],
  );

  const handleRefreshShelf = useCallback(async () => {
    if (shelfRefreshFlight.current) return;
    const flight = {};
    shelfRefreshFlight.current = flight;
    const admission = cache.getAdmission();
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      shelfRefreshFlight.current === flight &&
      cache.getAdmission() === admission &&
      runtimeCurrent();
    setRefreshing(true);
    setMessage(null);
    try {
      await refreshMobileLibraryIndex({ scope: "reading", wait: false });
      if (!isCurrent()) return;
      setIndexRefreshPollUntil(
        Date.now() + READING_INDEX_REFRESH_POLL_WINDOW_MS,
      );
      assertReadRefreshSucceeded(await loadData("refresh"));
    } catch (error) {
      if (!isCurrent()) return;
      getMobileActionFailureFeedback(
        error,
        {
          titleDescriptor: describeMessage(
            "sources:library.errors.refreshTitle",
          ),
          messageDescriptor: describeMessage("common:refreshFailures.library"),
        },
        { operation: "source_library.refresh" },
      );
      showRefreshNotice(describeMessage("common:refreshFailures.library"));
    } finally {
      if (shelfRefreshFlight.current === flight) {
        shelfRefreshFlight.current = null;
        setRefreshing(false);
      }
    }
  }, [cache, loadData]);

  const handleLibraryCollectionsApplied = useCallback(async () => {
    shelfScrollOffsetRef.current = 0;
    setActiveLibraryCollectionKey(null);
    disposeOverlay();
    setShelfSearchQuery("");
    setMessage(null);
    setLibraryCollectionFilterResetVersion((current) => current + 1);
    await loadData("silent");
  }, [disposeOverlay, loadData]);

  const handleSelectItem = useCallback(
    (item: SourceShelfItem, origin?: BookCoverAnchor) => {
      if (
        sessionRef.current ||
        removal.data.selection ||
        !latest.current.focused ||
        cache.getAdmission() !== admission
      )
        return;
      const currentItem = latest.current.filteredItems.find(
        (candidate) => candidate.item_db_id === item.item_db_id,
      );
      if (!currentItem) return;
      setMenuItemId(null);
      publishSession({
        id: ++nextSessionId.current,
        admission,
        shelfIdentity: latest.current.overlayShelfIdentity,
        selectedItemId: currentItem.item_db_id,
        snapshot: currentItem,
        origin,
        runtimeCurrent: authService.captureRuntimeGuard(),
        phase: "open",
        exit: "return",
        pendingMode: null,
        error: null,
      });
    },
    [admission, cache, publishSession, removal.data.selection],
  );

  const handleSwitchBook = useCallback(
    (item: SourceShelfItem) => {
      const current = sessionRef.current;
      if (
        !current ||
        current.phase !== "open" ||
        removal.data.selection ||
        !latest.current.filteredItems.some(
          (candidate) => candidate.item_db_id === item.item_db_id,
        )
      )
        return;
      openingIntent.current += 1;
      setHiddenCover(null);
      publishSession({
        ...current,
        selectedItemId: item.item_db_id,
        snapshot: item,
        origin: undefined,
        error: null,
      });
    },
    [publishSession, removal.data.selection],
  );

  const openItem = useCallback(
    async (requested: SourceShelfItem, mode: string) => {
      const session = sessionRef.current;
      const item = latest.current.filteredItems.find(
        (candidate) => candidate.item_db_id === requested.item_db_id,
      );
      if (
        !session ||
        session.phase !== "open" ||
        removal.data.selection ||
        !item ||
        session.selectedItemId !== item.item_db_id ||
        cache.getAdmission() !== session.admission ||
        !session.runtimeCurrent() ||
        !latest.current.focused ||
        !item.mode_capabilities?.[mode] ||
        item.mode_capabilities[mode] === "unsupported" ||
        isReadingModeBlockedByIndex(item, mode)
      )
        return;

      const intent = ++openingIntent.current;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const isCurrent = () => {
        const current = sessionRef.current;
        return (
          openingIntent.current === intent &&
          current?.id === session.id &&
          current.selectedItemId === item.item_db_id &&
          cache.getAdmission() === session.admission &&
          runtimeCurrent() &&
          session.runtimeCurrent() &&
          latest.current.focused &&
          latest.current.overlayShelfIdentity === session.shelfIdentity &&
          latest.current.filteredItems.some(
            (candidate) => candidate.item_db_id === item.item_db_id,
          )
        );
      };
      // Publish the gate synchronously, before transport or a second press.
      publishSession({
        ...session,
        phase: "resolving",
        snapshot: item,
        pendingMode: mode,
        error: null,
      });
      try {
        const pdf = mode === "reading" && isPdfShelfItem(item);
        const data = pdf
          ? null
          : await resolveLocalSourceOpenTarget(item.item_db_id, mode, () =>
              sourcesApi.openItem(item.item_db_id, mode),
            );
        if (!isCurrent()) return;
        const targetPath = pdf
          ? `/pdf/${encodeURIComponent(item.item_id)}`
          : mapBackendRouteToMobile(data!.path, data!.query ?? {});
        pendingNavigation.current = {
          isCurrent,
          commit: () => {
            trackEvent({
              event_name: "sources_open_item",
              module: "sources",
              action: "open_item",
              source_type: pdf ? "pdf" : mode,
              content_id: pdf ? item.item_id : String(item.item_db_id),
              attributes: { target_path: targetPath },
            });
            router.push(targetPath as never);
            libraryActivity.itemOpened({
              sourceId: "mobile:source-library",
              resource: toLibraryItemActivityResource(item, pdf ? "pdf" : mode),
              librarySource: activeSource
                ? {
                    id: activeSource.source_id,
                    title: activeSource.title,
                    type: activeSource.source_type,
                  }
                : undefined,
              mode,
            });
          },
        };
        publishSession({
          ...sessionRef.current!,
          phase: "closing",
          exit: "fade",
        });
      } catch (error) {
        if (!isCurrent()) return;
        trackEvent({
          event_name: "sources_open_item_failed",
          module: "sources",
          action: "open_item",
          source_type: mode,
          content_id: String(item.item_db_id),
          success: false,
        });
        const feedback = getMobileActionFailureFeedback(error, {
          titleDescriptor: describeMessage("sources:library.errors.modeTitle"),
          messageDescriptor: describeMessage(
            "sources:library.errors.modeMessage",
          ),
        });
        publishSession({
          ...sessionRef.current!,
          phase: "open",
          pendingMode: null,
          error: feedback.messageDescriptor,
        });
      }
    },
    [activeSource, cache, publishSession, removal.data.selection, router],
  );

  const handleOverlayHidden = useCallback(
    (sessionId: number) => {
      const current = sessionRef.current;
      if (!current || current.id !== sessionId) return;
      const destination = pendingNavigation.current;
      pendingNavigation.current = null;
      const navigate = destination?.isCurrent() === true;
      const restore =
        !navigate &&
        current.admission === cache.getAdmission() &&
        current.runtimeCurrent() &&
        latest.current.focused;
      const item = latest.current.filteredItems.find(
        (candidate) => candidate.item_db_id === current.selectedItemId,
      );
      disposeOverlay();
      if (navigate) destination!.commit();
      else if (restore) {
        const focusIntent = openingIntent.current;
        const mayRestore = () =>
          !sessionRef.current &&
          openingIntent.current === focusIntent &&
          current.admission === cache.getAdmission() &&
          current.runtimeCurrent() &&
          latest.current.focused;
        void (async () => {
          const restored =
            item &&
            (await coverRegistry.current?.restoreFocus(
              item.item_db_id,
              getBookCoverIdentity(item, activeSource?.source_type),
              mayRestore,
            ));
          if (!restored && mayRestore())
            focusBookControl(libraryHeading.current);
        })();
      }
    },
    [activeSource?.source_type, cache, disposeOverlay],
  );

  const handleOverlayBackground = useCallback(() => {
    openingIntent.current += 1;
    pendingNavigation.current = null;
    setHiddenCover(null);
    const current = sessionRef.current;
    if (current?.phase === "resolving")
      publishSession({ ...current, phase: "open", pendingMode: null });
  }, [publishSession]);

  const pageContentContainerStyle = {
    paddingHorizontal: 16,
    paddingTop: hideBack ? 16 : 12,
    paddingBottom: 140,
  };

  const cacheFailure = library.data.failure;
  const cacheMessage =
    cacheFailure &&
    (!library.data.hasDirectory ||
      !library.data.hasPage ||
      (cacheFailure instanceof CacheReadError &&
        ["forbidden", "not-found"].includes(cacheFailure.code)))
      ? getMobileActionFailureFeedback(cacheFailure, {
          titleDescriptor: describeMessage(
            "sources:library.errors.sourcesTitle",
          ),
          messageDescriptor: describeMessage(
            library.data.hasDirectory
              ? "sources:library.errors.itemsMessage"
              : "sources:library.errors.sourcesMessage",
          ),
        }).messageDescriptor
      : null;
  const retryCachedRead = () => {
    setMessage(null);
    void library.actions.retry();
  };
  const feedbackBanner = (
    <SourcesMessageBanner
      message={message ?? cacheMessage}
      onRetry={
        shelfSearch.data.error
          ? () => {
              setMessage(null);
              void shelfSearch.actions.retry();
            }
          : cacheFailure
            ? retryCachedRead
            : undefined
      }
    />
  );

  const header = (
    <>
      {hideBack ? null : <SourcesBackButton onPress={() => router.back()} />}
      {BOOK_MODE_FRAME_SPIKE ? (
        <BookModeFrameSpikeLauncher
          disabled={filteredItems.length === 0}
          onOpen={() => {
            const item = filteredItems[0];
            if (item) handleSelectItem(item);
          }}
        />
      ) : null}
      <MobileLibraryToolbar
        addAction={{
          accessibilityLabel: t("sources:uploads.actions.chooseFiles"),
          onPress: () => void chooseContentUploadFiles("reading"),
        }}
        isRefreshPending={refreshing}
        onRefresh={() => void handleRefreshShelf()}
        search={{
          noun: formatShelfSearchNoun("reading", t),
          onChange: setShelfSearchQuery,
          query: shelfSearchQuery,
        }}
      />
      {feedbackBanner}
      {library.data.hasDirectory ? (
        <LibraryCollectionFilter
          action={
            aiOrganizerSource ? (
              <LibraryCollectionOrganizer
                key={accountScopeKey}
                onApplied={handleLibraryCollectionsApplied}
                source={aiOrganizerSource}
              />
            ) : undefined
          }
          activeCollectionKey={activeLibraryCollectionKey}
          itemCount={
            activeSource?.item_count ?? activeSource?.items.length ?? 0
          }
          onSelect={handleSelectLibraryCollection}
          options={libraryCollectionOptions}
          resetVersion={libraryCollectionFilterResetVersion}
        />
      ) : null}
    </>
  );

  const shelfBlocked = Boolean(visibleSession || removal.data.selection);
  const content = (
    <View style={themedStyles.pageShell}>
      <View style={themedStyles.foregroundLayer}>
        <View
          testID="source-shelf-pager"
          style={themedStyles.sourcePagerViewport}
          pointerEvents={shelfBlocked ? "none" : "auto"}
          accessibilityElementsHidden={shelfBlocked}
          importantForAccessibility={
            shelfBlocked ? "no-hide-descendants" : "auto"
          }
        >
          <Text
            ref={libraryHeading}
            accessibilityRole="header"
            style={{
              position: "absolute",
              width: 1,
              height: 1,
              overflow: "hidden",
            }}
          >
            {t("sources:library.activityTitle")}
          </Text>
          <SourceShelfGrid
            coverRegistryRef={coverRegistry}
            interactive={!shelfBlocked}
            hiddenCoverIdentity={
              visibleSession &&
              hiddenCover?.sessionId === visibleSession.id &&
              hiddenCover.identity ===
                getBookCoverIdentity(
                  selectedItem ?? visibleSession.snapshot,
                  activeSource?.source_type,
                )
                ? hiddenCover.identity
                : null
            }
            key={accountScopeKey ?? "unbound"}
            activeSourceType={activeSource?.source_type}
            contentContainerStyle={pageContentContainerStyle}
            emptyContent={
              !library.data.hasDirectory ||
              (activeSource && !library.data.hasPage) ||
              cacheMessage ||
              shelfSearch.data.error ? (
                <></>
              ) : !activeSource ? (
                <EmptySourcesPrompt />
              ) : undefined
            }
            emptyMessage={
              shelfSearchQuery.trim()
                ? `${t("sources:library.search.noneTitle", {
                    noun: formatShelfSearchNoun(activeSource?.source_type, t),
                  })}. ${t("sources:library.search.noneMessage")}`
                : undefined
            }
            imageAuthToken={imageAuthToken}
            initialScrollOffset={
              initialShelfSessionRef.current?.accountScopeKey ===
              accountScopeKey
                ? initialShelfSessionRef.current.scrollOffset
                : 0
            }
            isLoading={
              loading ||
              refreshing ||
              (shelfSearch.data.isActive
                ? shelfSearch.data.isInitialLoading
                : loadingMoreShelf)
            }
            items={filteredItems}
            menuItemId={menuItemId}
            onToggleMenu={setMenuItemId}
            onRequestRemove={requestRemoval}
            ListHeaderComponent={header}
            ListFooterComponent={
              library.data.isLoadMoreError ? (
                <SourcesMessageBanner
                  message={describeMessage(
                    "sources:library.errors.itemsMessage",
                  )}
                  onRetry={() => void library.actions.retryPages()}
                />
              ) : null
            }
            loadingMessage={
              shelfSearch.data.isActive
                ? t("sources:library.search.loading")
                : undefined
            }
            shelfIdentity={JSON.stringify([
              BOOKS_LIBRARY_SOURCE_ID,
              activeLibraryCollectionKey,
            ])}
            onEndReached={handleLoadMoreShelfItems}
            onScrollOffsetChange={handleShelfScrollOffsetChange}
            onSelectItem={handleSelectItem}
          />
        </View>
        {visibleSession ? (
          <BookModeOverlay
            key={visibleSession.id}
            item={selectedItem ?? visibleSession.snapshot}
            items={filteredItems}
            activeSourceType={activeSource?.source_type}
            imageAuthToken={imageAuthToken}
            origin={visibleSession.origin}
            closing={
              visibleSession.phase === "closing" ? visibleSession.exit : null
            }
            pendingMode={visibleSession.pendingMode}
            error={visibleSession.error}
            removal={removal}
            loadingMore={
              shelfSearch.data.isActive
                ? shelfSearch.data.isLoadingMore
                : loadingMoreShelf
            }
            pageError={
              shelfSearch.data.isActive
                ? Boolean(shelfSearch.data.error)
                : library.data.isLoadMoreError
            }
            onLoadMore={handleLoadMoreShelfItems}
            onRetryPage={() => {
              if (shelfSearch.data.isActive) void shelfSearch.actions.retry();
              else void library.actions.retryPages();
            }}
            onSelect={handleSwitchBook}
            onOpen={(item, mode) => void openItem(item, mode)}
            onRemove={requestRemoval}
            onRequestClose={() => closeOverlay()}
            onHidden={() => handleOverlayHidden(visibleSession.id)}
            onBackground={handleOverlayBackground}
            onHideCover={(identity) => {
              if (sessionRef.current?.id === visibleSession.id)
                setHiddenCover(
                  identity ? { sessionId: visibleSession.id, identity } : null,
                );
            }}
            measureCover={(id, identity) =>
              coverRegistry.current?.measure(id, identity) ??
              Promise.resolve(null)
            }
          />
        ) : (
          <LibraryEntryRemovalSheet {...removal} />
        )}
      </View>
    </View>
  );

  if (embeddedInLibraryPager) return content;

  return (
    <SafeAreaView
      edges={hideBack ? ["top", "left", "right"] : undefined}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <MobileNavBackdrop />
      <LibraryCategoryNav activeCategory="books" />
      {content}
    </SafeAreaView>
  );
}

export default function BooksLibraryRoute() {
  return <BooksLibraryScreen />;
}
