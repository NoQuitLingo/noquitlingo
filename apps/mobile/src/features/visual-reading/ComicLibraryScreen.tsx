import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { LegendList } from "@legendapp/list/react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { authFetch, authService } from "@noquitlingo/api";
import {
  assertReadRefreshSucceeded,
  buildLibraryCatalogCollectionOptions,
  deriveVisualReadingCardState,
  libraryCatalogItemMatchesCollection,
  matchesLibraryCatalogSearch,
  sortVisualReadingItems,
  supportsLibraryCollectionOrganizer,
  useComicLibraryReadModel,
  useLibraryCollectionsReadModel,
  useLibraryEntryRemoval,
} from "@noquitlingo/shared";
import {
  refreshCapabilitiesOnRejection,
  useClientCapabilities,
} from "@noquitlingo/shared/client-policy";
import { Images, RefreshCw } from "lucide-react-native";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { BookCoverAnimationProvider } from "../../components/library/BookCoverAnimation";
import { LibraryCategoryNav } from "../../components/library/LibraryCategoryNav";
import { LibraryCollectionFilter } from "../../components/library/LibraryCollectionFilter";
import { MobileLibraryToolbar } from "../../components/library/MobileLibraryToolbar";
import { useTabScrollPadding } from "../../navigation/MobileTabScreen";
import { useLegendCoverGrid } from "../../components/library/useCoverGridLayout";
import { MobileNavBackdrop } from "../../components/nav/MobileNavBackdrop";
import { StyledPressable } from "../../components/ui/StyledPressable";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../components/ui/nativeNotice";
import { LibraryEntryRemovalSheet } from "../../components/library/LibraryEntryRemovalSheet";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileRoutes } from "../../navigation/routes";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { trackEvent, trackScreenView } from "../../utils/analyticsTracker";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import { useManualRefresh } from "../../hooks/useManualRefresh";
import { LibraryCollectionOrganizer } from "../sources/screens/LibraryCollectionOrganizer";
import { buildSourceCoverImageSource } from "../sources/sourceCoverImage";
import { resolveSourceCoverUrl } from "../sources/sourceCoverUrl";
import { useComicOcrItemJobs } from "../nav/useComicOcrItemJobs";
import { ComicLibraryCard } from "./ComicLibraryParts";
import {
  refreshVisualReadingIndex,
  type ComicCatalogItemWithProgress,
} from "./comicApi";
import { getComicSourceId } from "./comicReaderState";
import { useComicImageAuthToken } from "./useComicImageAuthToken";
import { useMobileContentUploadActions } from "../content-upload/MobileContentUploadProvider";

const COMIC_COLLECTION_SOURCE_ID = "builtin:visual-reading:local";
const NO_COMIC_SOURCE_IDS: readonly string[] = [];

const getComicItemId = (item: ComicCatalogItemWithProgress) =>
  String(item.id || item.filename || "").trim();

const getComicItemSourceId = (item: ComicCatalogItemWithProgress) => {
  const sourceId = String(item.source_id || "").trim();
  if (sourceId) return sourceId;
  const itemId = getComicItemId(item);
  return itemId ? getComicSourceId(itemId) : "";
};

type ComicLibraryScreenProps = {
  activeInLibraryPager?: boolean;
  embeddedInLibraryPager?: boolean;
};

export default function ComicLibraryScreen(
  props: ComicLibraryScreenProps = {},
) {
  return (
    <BookCoverAnimationProvider>
      <ComicLibraryContent {...props} />
    </BookCoverAnimationProvider>
  );
}

function ComicLibraryContent({
  activeInLibraryPager = true,
  embeddedInLibraryPager = false,
}: ComicLibraryScreenProps) {
  const { formatter, locale, t } = useI18n();

  const { chooseFiles } = useMobileContentUploadActions();
  const { surfaces, colors } = useMobileTheme();
  const styles = useThemedStyles(comicLibraryStyles);
  const router = useRouter();
  const cache = getMobileClientCache();
  const removal = useLibraryEntryRemoval({
    cache,
    onRemoved: (target) =>
      showNativeNotice({
        message: describeMessage("content:libraryRemoval.success", {
          title: target.title,
        }),
        tone: "success",
      }),
    onFailure: (error) =>
      reportMobileActionFailure(error, { operation: "library.comic.remove" }),
  });
  const requestRemoval = useCallback(
    (item: ComicCatalogItemWithProgress) => {
      if (typeof item.id !== "string" || !item.id.trim()) return;
      removal.actions.request({
        kind: "comic",
        itemId: item.id,
        title: item.title,
      });
    },
    [removal.actions.request],
  );
  const accountScopeKey = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getScope(), [cache]),
    useCallback(() => cache.getScope(), [cache]),
  );
  const accountScopeKeyRef = useRef(accountScopeKey);
  const [activeCollectionKey, setActiveCollectionKey] = useState<string | null>(
    null,
  );
  const [collectionFilterResetVersion, setCollectionFilterResetVersion] =
    useState(0);
  const [indexRefreshing, setIndexRefreshing] = useState(false);
  const [librarySearchQuery, setLibrarySearchQuery] = useState("");
  const { accessToken: imageAuthToken, syncAccessToken: syncImageAuthToken } =
    useComicImageAuthToken();
  const library = useComicLibraryReadModel({
    cache,
    request: authFetch,
    locale,
  });
  const collections = useLibraryCollectionsReadModel({
    cache,
    request: authFetch,
    locale,
    sourceId: COMIC_COLLECTION_SOURCE_ID,
  });
  const refreshLibrary = library.actions.refresh;
  const refreshCollections = collections.actions.refresh;
  const refreshAll = useCallback(
    () => Promise.all([refreshLibrary(), refreshCollections()]),
    [refreshCollections, refreshLibrary],
  );
  const manualRefresh = useManualRefresh(refreshAll, accountScopeKey, () =>
    showRefreshNotice(describeMessage("common:refreshFailures.library")),
  );
  const hasFocused = useRef(false);
  const indexRefreshPending = useRef<object | null>(null);

  useEffect(
    () => () => {
      indexRefreshPending.current = null;
    },
    [],
  );

  useEffect(() => {
    if (accountScopeKeyRef.current === accountScopeKey) return;
    accountScopeKeyRef.current = accountScopeKey;
    indexRefreshPending.current = null;
    setActiveCollectionKey(null);
    setCollectionFilterResetVersion((version) => version + 1);
    setIndexRefreshing(false);
    setLibrarySearchQuery("");
  }, [accountScopeKey]);

  const sortedItems = useMemo(
    () => sortVisualReadingItems(library.data.items, formatter.compare),
    [formatter, library.data.items],
  );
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
  const collectionFilteredItems = useMemo(
    () =>
      activeCollection
        ? sortedItems.filter((item) =>
            libraryCatalogItemMatchesCollection(item.id, activeCollection),
          )
        : sortedItems,
    [activeCollection, sortedItems],
  );
  const visibleItems = useMemo(
    () =>
      collectionFilteredItems.filter((item) =>
        matchesLibraryCatalogSearch({
          fields: [item.title, item.format],
          locale,
          query: librarySearchQuery,
        }),
      ),
    [collectionFilteredItems, librarySearchQuery, locale],
  );
  const paddingBottom = useTabScrollPadding(142);
  const removalId = removal.data.selection?.target.itemId;
  const removalItem = removalId
    ? library.data.items.find((item) => item.id === removalId)
    : undefined;
  const { listRef, columnCount, coverWidth, onLayout, scrollProps } =
    useLegendCoverGrid(visibleItems, {
      itemKey: "id",
      paddingTop: 16,
      fullPane: embeddedInLibraryPager,
    });
  const organizerSource =
    collectionSource &&
    supportsLibraryCollectionOrganizer(collectionSource) &&
    (collectionSource.item_count ?? collectionSource.items.length) > 0
      ? collectionSource
      : null;
  const sourceIds = useMemo(
    () =>
      Array.from(
        new Set(
          sortedItems
            .map(getComicItemSourceId)
            .filter((sourceId): sourceId is string => Boolean(sourceId)),
        ),
      ),
    [sortedItems],
  );
  const ocrSourceIds = activeInLibraryPager ? sourceIds : NO_COMIC_SOURCE_IDS;
  const ocr = useClientCapabilities(activeInLibraryPager)?.features.ocr;
  const canStartOcrJob =
    ocr?.state === "available" && ocr.comic_item_jobs === true;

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

  const {
    data: { jobsBySourceId: ocrJobs, startingSourceIds: startingOcrSourceIds },
    actions: { startJob },
  } = useComicOcrItemJobs({ sourceIds: ocrSourceIds });

  useFocusEffect(
    useCallback(() => {
      if (!activeInLibraryPager) return;
      trackScreenView("visual_reading_library");
      void syncImageAuthToken();
      // Embedded pager pages stay mounted and their cache-backed models own
      // revalidation. A category switch must not trigger a second visible load.
      if (hasFocused.current && !embeddedInLibraryPager)
        void refreshAll().catch(() => undefined);
      hasFocused.current = true;
    }, [
      activeInLibraryPager,
      embeddedInLibraryPager,
      refreshAll,
      syncImageAuthToken,
    ]),
  );

  const openComic = useCallback(
    (item: ComicCatalogItemWithProgress) => {
      const itemId = getComicItemId(item);
      if (!itemId || deriveVisualReadingCardState(item) === "unreadable")
        return;
      const state = deriveVisualReadingCardState(item);
      trackEvent({
        event_name:
          state === "continue"
            ? "visual_reading_resume_comic"
            : "visual_reading_open_comic",
        module: "visual_reading",
        action: state === "continue" ? "resume_comic" : "open_comic",
        source_type: "comic",
        content_id: itemId,
        attributes: { card_state: state },
      });
      router.push(mobileRoutes.comicReader(itemId) as never);
    },
    [router],
  );

  const startOcrJob = useCallback(
    async (item: ComicCatalogItemWithProgress) => {
      const itemId = getComicItemId(item);
      const sourceId = getComicItemSourceId(item);
      if (!itemId || !sourceId) return;
      const current = authService.captureRuntimeGuard();

      try {
        const job = await refreshCapabilitiesOnRejection(
          startJob(sourceId, item.title),
        );
        if (!current()) return;
        if (job) {
          trackEvent({
            event_name: "visual_reading_start_comic_ocr_job",
            module: "visual_reading",
            action: "start_comic_ocr_job",
            source_type: "comic",
            content_id: itemId,
            attributes: {
              status: job.status,
              total_targets: job.total_targets,
            },
          });
        }
      } catch (error) {
        if (!current()) return;

        reportMobileActionFailure(error, { operation: "comic.ocr.start" });
        const feedback = getMobileActionFailureFeedback(error, {});
        showNativeNotice({
          message: feedback.messageDescriptor,
          tone: "warning",
          dedupeKey: "comic-ocr-start",
        });
      }
    },
    [startJob],
  );

  const refreshCatalogIndex = useCallback(() => {
    if (indexRefreshPending.current) return;
    const flight = {};
    indexRefreshPending.current = flight;
    setIndexRefreshing(true);
    trackEvent({
      event_name: "visual_reading_retry_catalog_load",
      module: "visual_reading",
      action: "retry_catalog_load",
      source_type: "comic",
      content_id: "visual-reading",
    });
    void (async () => {
      const runtimeCurrent = authService.captureRuntimeGuard();
      const isCurrent = () =>
        indexRefreshPending.current === flight && runtimeCurrent();
      try {
        await refreshVisualReadingIndex();
        if (isCurrent()) assertReadRefreshSucceeded(await refreshAll());
      } catch (error) {
        if (isCurrent()) {
          reportMobileActionFailure(error, {
            operation: "comic.library.refresh-index",
          });
          showRefreshNotice(describeMessage("common:refreshFailures.library"));
        }
      } finally {
        if (indexRefreshPending.current === flight) {
          indexRefreshPending.current = null;
          setIndexRefreshing(false);
        }
      }
    })();
  }, [refreshAll]);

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

  const retryCatalogLoad = useCallback(() => {
    void manualRefresh.refresh();
  }, [manualRefresh.refresh]);

  const initialLoading = library.data.isLoading && !library.data.hasContent;
  const failureMessage =
    library.data.failure && !library.data.hasContent
      ? getMobileActionFailureFeedback(library.data.failure, {
          titleDescriptor: describeMessage(
            "content:comic.visualReadingUnavailable",
          ),
          messageDescriptor: describeMessage(
            "content:comic.mobileLibraryFailed",
          ),
        }).message
      : null;

  const renderComicCard = useCallback(
    ({ item }: { item: ComicCatalogItemWithProgress }) => {
      const sourceId = getComicItemSourceId(item);
      return (
        <ComicLibraryCard
          item={item}
          imageAuthToken={imageAuthToken}
          ocrJob={sourceId ? ocrJobs[sourceId] : null}
          isStartingOcrJob={
            sourceId ? Boolean(startingOcrSourceIds[sourceId]) : false
          }
          onOpen={openComic}
          onStartOcrJob={canStartOcrJob ? startOcrJob : undefined}
          onRemove={requestRemoval}
        />
      );
    },
    [
      canStartOcrJob,
      imageAuthToken,
      ocrJobs,
      openComic,
      requestRemoval,
      startingOcrSourceIds,
      startOcrJob,
    ],
  );

  const content = (
    <>
      {/* FlatList combines item keys into a row key; an insertion can
          unmount every following cover. LegendList retains the item keys. */}
      <LegendList
        ref={listRef}
        data={visibleItems}
        numColumns={columnCount}
        onLayout={onLayout}
        {...scrollProps}
        recycleItems={false}
        estimatedItemSize={coverWidth ? coverWidth * 1.5 + 48 : 300}
        extraData={renderComicCard}
        maintainVisibleContentPosition={false}
        keyExtractor={(item, index) => getComicItemId(item) || `comic-${index}`}
        keyboardShouldPersistTaps="handled"
        refreshing={manualRefresh.refreshing}
        onRefresh={() => void manualRefresh.refresh()}
        showsVerticalScrollIndicator={false}
        columnWrapperStyle={
          visibleItems.length > 0 ? styles.gridRow : undefined
        }
        contentContainerStyle={[styles.listContent, { paddingBottom }]}
        ListHeaderComponent={
          <View>
            <MobileLibraryToolbar
              addAction={{
                accessibilityLabel: t("sources:uploads.actions.chooseFiles"),
                onPress: () => void chooseFiles("comic"),
              }}
              isRefreshPending={indexRefreshing || manualRefresh.refreshing}
              onRefresh={refreshCatalogIndex}
              search={{
                noun: t("sources:library.searchNouns.visualReading"),
                onChange: setLibrarySearchQuery,
                query: librarySearchQuery,
              }}
            />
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
              itemCount={library.data.hasContent ? sortedItems.length : null}
              onSelect={setActiveCollectionKey}
              options={collectionOptions}
              resetVersion={collectionFilterResetVersion}
            />
          </View>
        }
        renderItem={renderComicCard}
        ListEmptyComponent={
          initialLoading ? (
            <View style={styles.loadingState}>
              <ActivityIndicator
                testID="comic-library-loading"
                accessibilityRole="progressbar"
                accessibilityLabel={t("content:comic.loadingLocal")}
                color={colors.text.muted}
              />
            </View>
          ) : failureMessage ? (
            <View style={styles.stateCard}>
              <Text accessibilityRole="header" style={styles.stateTitle}>
                {t("content:comic.visualReadingUnavailable")}
              </Text>
              <Text style={styles.stateMessage}>{failureMessage}</Text>
              <StyledPressable
                accessibilityRole="button"
                onPress={retryCatalogLoad}
                style={({ pressed }) => [
                  styles.stateAction,
                  pressed ? styles.stateActionPressed : null,
                ]}
              >
                <RefreshCw size={14} color={colors.text.primary} />
                <Text style={styles.stateActionText}>
                  {t("common:actions.retry")}
                </Text>
              </StyledPressable>
            </View>
          ) : sortedItems.length === 0 ? (
            <View style={styles.stateCard}>
              <Images color={colors.text.muted} size={42} />
              <Text accessibilityRole="header" style={styles.stateTitle}>
                {t("content:comic.empty")}
              </Text>
              <Text style={styles.stateMessage}>
                {t("sources:uploads.destination.formats")}
              </Text>
            </View>
          ) : (
            <View style={styles.stateCard}>
              <Images color={colors.text.muted} size={42} />
              <Text accessibilityRole="header" style={styles.stateTitle}>
                {t("sources:library.search.noneTitle", {
                  noun: t("sources:library.searchNouns.visualReading"),
                })}
              </Text>
              <Text style={styles.stateMessage}>
                {t("sources:library.search.noneMessage")}
              </Text>
              <StyledPressable
                accessibilityRole="button"
                onPress={clearFilters}
                style={({ pressed }) => [
                  styles.stateAction,
                  pressed ? styles.stateActionPressed : null,
                ]}
              >
                <Text style={styles.stateActionText}>
                  {t("sources:library.actions.showAll")}
                </Text>
              </StyledPressable>
            </View>
          )
        }
      />
      <LibraryEntryRemovalSheet
        {...removal}
        cover={buildSourceCoverImageSource(
          resolveSourceCoverUrl(removalItem?.thumbnail_url),
          imageAuthToken,
          { accessTokenQueryFallback: false },
        )}
      />
    </>
  );

  if (embeddedInLibraryPager) {
    return <View style={[surfaces.page, styles.page]}>{content}</View>;
  }

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[surfaces.page, styles.page]}
    >
      <MobileNavBackdrop />
      <LibraryCategoryNav activeCategory="comics" />
      {content}
    </SafeAreaView>
  );
}

const comicLibraryStyles = createThemedStyles(({ colors }) => ({
  gridRow: {
    columnGap: Platform.OS === "ios" ? 12 : 13,
    rowGap: 18,
  },
  listContent: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  loadingState: { alignItems: "center", paddingVertical: 32 },
  page: {
    backgroundColor: colors.surface.canvas,
    flex: 1,
  },
  stateAction: {
    alignItems: "center",
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    marginTop: 18,
    minHeight: 44,
    paddingHorizontal: 18,
  },
  stateActionPressed: {
    backgroundColor: colors.surface.cardHover,
  },
  stateActionText: {
    color: colors.text.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  stateCard: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderColor: colors.border.default,
    borderRadius: 18,
    borderStyle: "dashed",
    borderWidth: 1,
    marginTop: 22,
    paddingHorizontal: 24,
    paddingVertical: 42,
  },
  stateMessage: {
    color: colors.text.muted,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 8,
    maxWidth: 290,
    textAlign: "center",
  },
  stateTitle: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
    marginTop: 14,
    textAlign: "center",
  },
}));
