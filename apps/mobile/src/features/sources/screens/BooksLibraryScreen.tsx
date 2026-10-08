import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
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
  type SourceType,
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
import { CachedCoverImage as Image } from "../../../components/CachedCoverImage";
import { BookOpen, Headphones, Images, Target } from "lucide-react-native";

import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { createPollingGate } from "../../../utils/pollingGate";
import { refreshMobileLibraryIndex } from "../../../currentActivity/mobileLibraryIndexActivity";
import { rgbaToken } from "../../../styles/tokens";
import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { HeaderBackButton } from "../../../components/ui";
import { NavigationContentEntrance } from "../../../components/ui/NavigationContentEntrance";
import { LibraryCategoryNav } from "../../../components/library/LibraryCategoryNav";
import { MobileLibraryToolbar } from "../../../components/library/MobileLibraryToolbar";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { LibraryEntryRemovalSheet } from "../../../components/library/LibraryEntryRemovalSheet";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import {
  GeneratedCover,
  type GeneratedCoverKind,
  getGeneratedCoverKind,
  getGeneratedCoverLabel,
} from "../../../components/GeneratedCover";
import { useNavBackHandler } from "../../nav/useNavBackHandler";
import { useProtectedImageAuthToken } from "../../../hooks/useProtectedImageAuthToken";
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { LibraryCollectionOrganizer } from "./LibraryCollectionOrganizer";
import { LibraryCollectionFilter } from "../../../components/library/LibraryCollectionFilter";
import { SourceShelfGrid } from "./SourceShelfGrid";
import { styles } from "./SourcesScreen.styles";
import {
  type LibraryCollectionOption,
  formatModeDescription,
  formatModeLabel,
  formatShelfItemTime,
  formatShelfSearchNoun,
  formatSourceTypeLabel,
  getBookMonogram,
  getCapabilityRank,
  getShelfIndexPresentation,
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
import { createThemedStyles } from "../../../theme/mobileTheme";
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

const getModeIcon = (mode: string) => {
  if (mode === "sentence_study") return Target;
  if (mode.startsWith("audiobook")) return Headphones;
  if (mode === "visual_reading" || mode === "pdf") return Images;
  return BookOpen;
};

const READING_INDEX_POLL_MS = 3000;
const READING_INDEX_REFRESH_POLL_WINDOW_MS = 15000;

const getGeneratedCoverKindForShelfItem = (
  sourceType?: SourceType,
  sourceFormat?: string | null,
): GeneratedCoverKind => {
  if (sourceType === "audiobook") return "audio";
  if (sourceType === "visual-reading") return "comic";
  if (sourceFormat?.trim().toLowerCase() === "pdf") return "pdf";
  return getGeneratedCoverKind(sourceType);
};

function SourceShelfDetail({
  activeSourceType,
  imageAuthToken,
  item,
  onBack,
  onOpenItem,
  onRemove,
}: {
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  item: SourceShelfItem;
  onBack: () => void;
  onOpenItem: (item: SourceShelfItem, mode: string) => void;
  onRemove: (item: SourceShelfItem) => void;
}) {
  const { colors } = useMobileTheme();
  const themedSourceDetailStyles = useThemedStyles(sourceDetailStyles);
  const { formatter, t } = useI18n();
  const coverImageUrl = resolveSourceListCoverUrl(item);
  const coverImageSource = buildSourceCoverImageSource(
    coverImageUrl,
    imageAuthToken,
    { deferProtectedUntilToken: true },
  );
  const generatedCoverKind = getGeneratedCoverKindForShelfItem(
    activeSourceType,
    item.source_format,
  );
  const indexState = getShelfIndexPresentation(item, { formatter, t });
  const modes = Object.entries(item.mode_capabilities ?? {})
    .sort((a, b) => {
      const rankDiff = getCapabilityRank(b[1]) - getCapabilityRank(a[1]);
      if (rankDiff !== 0) return rankDiff;
      return formatter.compare(a[0], b[0]);
    })
    .filter(([, capability]) => capability !== "unsupported");

  return (
    <ScrollView
      contentContainerStyle={themedSourceDetailStyles.content}
      showsVerticalScrollIndicator={false}
    >
      <HeaderBackButton
        accessibilityLabel={t("sources:library.actions.back")}
        className="-ml-2"
        onPress={onBack}
        testID="source-detail-back-button"
      />

      <View style={themedSourceDetailStyles.heroRow}>
        <View
          className="overflow-hidden rounded-[16px] border"
          style={[
            themedSourceDetailStyles.cover,
            {
              backgroundColor: colors.surface.subtle,
            },
          ]}
        >
          {coverImageSource ? (
            <Image
              source={coverImageSource}
              style={themedSourceDetailStyles.coverMedia}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={coverImageUrl}
            />
          ) : (
            <GeneratedCover
              glyph={getBookMonogram(item.title)}
              kind={generatedCoverKind}
              label={getGeneratedCoverLabel(generatedCoverKind, t)}
              title={item.title}
            />
          )}
        </View>

        <View style={themedSourceDetailStyles.heroText}>
          <Text style={themedSourceDetailStyles.typePill}>
            {formatSourceTypeLabel(activeSourceType, t)}
          </Text>
          <Text style={themedSourceDetailStyles.title} numberOfLines={4}>
            {item.title}
          </Text>
          <Text style={themedSourceDetailStyles.subtitle}>
            {formatShelfItemTime(item, { formatter, t })}
          </Text>
        </View>
      </View>

      {indexState ? (
        <View style={themedSourceDetailStyles.indexNotice}>
          <Text style={themedSourceDetailStyles.indexNoticeTitle}>
            {indexState.label}
          </Text>
          <Text style={themedSourceDetailStyles.indexNoticeText}>
            {indexState.detail}
          </Text>
        </View>
      ) : null}

      <View style={themedSourceDetailStyles.sectionHeaderRow}>
        <Text style={themedSourceDetailStyles.sectionTitle}>
          {t("sources:library.modes.sectionTitle")}
        </Text>
        <Text style={themedSourceDetailStyles.sectionMeta}>
          {t("sources:library.modes.selectToStart")}
        </Text>
      </View>

      <View style={themedSourceDetailStyles.modeList}>
        {modes.length > 0 ? (
          modes.map(([mode, capability]) => {
            const ModeIcon = getModeIcon(mode);
            const blocked = isReadingModeBlockedByIndex(item, mode);
            return (
              <Pressable
                key={mode}
                accessibilityRole="button"
                disabled={blocked}
                onPress={() => {
                  if (!blocked) onOpenItem(item, mode);
                }}
                style={[
                  themedSourceDetailStyles.modeCard,
                  capability === "native"
                    ? themedSourceDetailStyles.modeCardNative
                    : null,
                  blocked ? themedSourceDetailStyles.modeCardDisabled : null,
                ]}
              >
                <View style={themedSourceDetailStyles.modeIconWrap}>
                  <ModeIcon size={18} color={colors.text.primary} />
                </View>
                <View style={themedSourceDetailStyles.modeTextBlock}>
                  <Text style={themedSourceDetailStyles.modeTitle}>
                    {formatModeLabel(mode, t)}
                  </Text>
                  <Text
                    style={themedSourceDetailStyles.modeDescription}
                    numberOfLines={2}
                  >
                    {formatModeDescription(mode, t)}
                  </Text>
                  {blocked ? (
                    <Text
                      style={themedSourceDetailStyles.modeBlockedText}
                      numberOfLines={2}
                    >
                      {indexState?.label ?? t("sources:library.index.notReady")}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })
        ) : (
          <View style={themedSourceDetailStyles.emptyModeCard}>
            <Text style={themedSourceDetailStyles.modeDescription}>
              {t("sources:library.modes.none")}
            </Text>
          </View>
        )}
      </View>
      {item.item_type === "book" &&
      typeof item.item_id === "string" &&
      item.item_id.trim() &&
      item.source_format?.trim().toLowerCase() !== "plain_text" ? (
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={t("content:libraryRemoval.a11y", {
            title: item.title,
          })}
          onPress={() => onRemove(item)}
          style={({ pressed }) => [
            themedSourceDetailStyles.removeButton,
            pressed ? themedSourceDetailStyles.removeButtonPressed : null,
          ]}
        >
          <Text style={themedSourceDetailStyles.removeText}>
            {t("content:libraryRemoval.action")}
          </Text>
        </StyledPressable>
      ) : null}
    </ScrollView>
  );
}

const sourceDetailStyles = createThemedStyles(({ colors }) => ({
  content: {
    paddingBottom: 140,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  cover: {
    aspectRatio: 2 / 3,
    borderColor: rgbaToken(colors.surface.subtleRgb, 0.86),
    width: 128,
  },
  coverMedia: {
    height: "100%",
    width: "100%",
  },
  emptyModeCard: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderColor: colors.border.default,
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
  },
  heroRow: {
    flexDirection: "row",
    gap: 16,
    marginTop: 22,
  },
  heroText: {
    flex: 1,
    justifyContent: "center",
    minWidth: 0,
  },
  indexNotice: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderColor: colors.border.default,
    borderRadius: 18,
    borderWidth: 1,
    marginTop: 18,
    padding: 14,
  },
  indexNoticeText: {
    color: colors.text.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },
  indexNoticeTitle: {
    color: colors.text.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  modeCard: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.97),
    borderColor: colors.border.default,
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  modeCardNative: {
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.26),
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.08),
  },
  modeCardDisabled: {
    opacity: 0.55,
  },
  modeBlockedText: {
    color: colors.status.warning,
    fontSize: 11,
    fontWeight: "800",
    marginTop: 6,
  },
  modeDescription: {
    color: colors.text.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  modeIconWrap: {
    alignItems: "center",
    backgroundColor: colors.surface.canvas,
    borderRadius: 999,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  modeList: {
    gap: 10,
  },
  modeTextBlock: {
    flex: 1,
    minWidth: 0,
  },
  modeTitle: {
    color: colors.text.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  removeButton: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 12,
    marginTop: 20,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  removeButtonPressed: { backgroundColor: colors.surface.cardHover },
  removeText: { color: colors.status.errorFg, fontSize: 14, fontWeight: "700" },
  sectionHeaderRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 12,
    marginTop: 26,
  },
  sectionMeta: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  sectionTitle: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "800",
  },
  subtitle: {
    color: colors.text.muted,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
  },
  title: {
    color: colors.text.primary,
    fontSize: 24,
    fontWeight: "800",
    lineHeight: 30,
    marginTop: 10,
  },
  typePill: {
    alignSelf: "flex-start",
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
    overflow: "hidden",
    paddingHorizontal: 10,
    paddingVertical: 5,
    textTransform: "uppercase",
  },
}));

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
  const accountScopeKey = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getScope(), [cache]),
    useCallback(() => cache.getScope(), [cache]),
  );
  const initialShelfSessionRef = useRef(
    booksShelfSessionState?.accountScopeKey === accountScopeKey
      ? booksShelfSessionState
      : null,
  );
  const accountScopeKeyRef = useRef(accountScopeKey);
  const [activeLibraryCollectionKey, setActiveLibraryCollectionKey] = useState<
    string | null
  >(() => initialShelfSessionRef.current?.activeLibraryCollectionKey ?? null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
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
      };
    }, [activeInLibraryPager, syncImageAuthToken]),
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
    setSelectedItemId(null);
    setShelfSearchQuery("");
    setMessage(null);
    setIndexRefreshPollUntil(null);
    setIndexStatusProbeComplete(false);
    setLibraryCollectionFilterResetVersion((current) => current + 1);
    setRefreshing(false);
  }, [accountScopeKey]);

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
  const selectedItem = useMemo(
    () =>
      selectedItemId == null
        ? null
        : (filteredItems.find((item) => item.item_db_id === selectedItemId) ??
          null),
    [filteredItems, selectedItemId],
  );
  const removal = useLibraryEntryRemoval({
    cache,
    onRemoved: (target) => {
      // Successful invalidation can withdraw selectedItem before this callback.
      // Keep the request-owned UI identity, but never close a newer detail.
      const detail = removalDetailRef.current;
      if (detail?.itemId === target.itemId) {
        setSelectedItemId((current) =>
          current === detail.itemDbId ? null : current,
        );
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
      if (
        removal.data.isRemoving ||
        item.item_type !== "book" ||
        typeof item.item_id !== "string" ||
        !item.item_id.trim() ||
        item.source_format?.trim().toLowerCase() === "plain_text"
      )
        return;
      removalDetailRef.current = {
        itemId: item.item_id,
        itemDbId: item.item_db_id,
      };
      removal.actions.request({
        kind: "reading",
        itemId: item.item_id,
        title: item.title,
      });
    },
    [removal.actions.request, removal.data.isRemoving],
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
    if (selectedItemId != null && !selectedItem) {
      setSelectedItemId(null);
    }
  }, [selectedItem, selectedItemId]);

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
      setSelectedItemId(null);
    },
    [],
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

  const handleBackFromDetail = useCallback(() => {
    setSelectedItemId(null);
  }, []);

  useNavBackHandler({
    enabled: selectedItem != null,
    onBack: handleBackFromDetail,
  });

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
    setSelectedItemId(null);
    setShelfSearchQuery("");
    setMessage(null);
    setLibraryCollectionFilterResetVersion((current) => current + 1);
    await loadData("silent");
  }, [loadData]);

  const handleSelectItem = useCallback((item: SourceShelfItem) => {
    setSelectedItemId(item.item_db_id);
  }, []);

  const openItem = useCallback(
    async (item: SourceShelfItem, mode: string) => {
      setMessage(null);
      if (mode === "reading" && isPdfShelfItem(item)) {
        const targetPath = `/pdf/${encodeURIComponent(item.item_id)}`;
        trackEvent({
          event_name: "sources_open_item",
          module: "sources",
          action: "open_item",
          source_type: "pdf",
          content_id: item.item_id,
          attributes: { target_path: targetPath },
        });
        router.push(targetPath as never);
        libraryActivity.itemOpened({
          sourceId: "mobile:source-library",
          resource: toLibraryItemActivityResource(item, "pdf"),
          librarySource: activeSource
            ? {
                id: activeSource.source_id,
                title: activeSource.title,
                type: activeSource.source_type,
              }
            : undefined,
          mode: "reading",
        });
        return;
      }
      try {
        const data = await resolveLocalSourceOpenTarget(
          item.item_db_id,
          mode,
          () => sourcesApi.openItem(item.item_db_id, mode),
        );
        const targetPath = mapBackendRouteToMobile(data.path, data.query ?? {});
        trackEvent({
          event_name: "sources_open_item",
          module: "sources",
          action: "open_item",
          source_type: mode,
          content_id: String(item.item_db_id),
          attributes: { target_path: targetPath },
        });
        router.push(targetPath as never);
        libraryActivity.itemOpened({
          sourceId: "mobile:source-library",
          resource: toLibraryItemActivityResource(item, mode),
          librarySource: activeSource
            ? {
                id: activeSource.source_id,
                title: activeSource.title,
                type: activeSource.source_type,
              }
            : undefined,
          mode,
        });
      } catch (error) {
        trackEvent({
          event_name: "sources_open_item_failed",
          module: "sources",
          action: "open_item",
          source_type: mode,
          content_id: String(item.item_db_id),
          success: false,
        });
        setMessage(
          getMobileActionFailureFeedback(error, {
            titleDescriptor: describeMessage(
              "sources:library.errors.modeTitle",
            ),
            messageDescriptor: describeMessage(
              "sources:library.errors.modeMessage",
            ),
          }).messageDescriptor,
        );
      }
    },
    [activeSource, router],
  );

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

  const content = (
    <View style={themedStyles.pageShell}>
      <View style={themedStyles.foregroundLayer}>
        <View
          testID="source-shelf-pager"
          style={themedStyles.sourcePagerViewport}
        >
          <SourceShelfGrid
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
        {selectedItem ? (
          <View style={themedStyles.detailOverlay}>
            <NavigationContentEntrance
              active={isSourceScreenFocused}
              style={themedStyles.foregroundLayer}
            >
              <SourceShelfDetail
                activeSourceType={activeSource?.source_type}
                imageAuthToken={imageAuthToken}
                item={selectedItem}
                onBack={handleBackFromDetail}
                onOpenItem={(item, mode) => void openItem(item, mode)}
                onRemove={requestRemoval}
              />
            </NavigationContentEntrance>
          </View>
        ) : null}
      </View>
      <LibraryEntryRemovalSheet {...removal} />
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
