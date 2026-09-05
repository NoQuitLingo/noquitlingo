import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import {
  type LocalSourceLibrarySource,
  type SourceShelfItem,
  type SourceType,
  sourcesApi,
} from "@lumoralingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSourceShelfSearch } from "@lumoralingo/shared";
import {
  libraryActivity,
  useActivitySource,
  type ActivityContributionV1,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import { useCurrentUser } from "@lumoralingo/store";
import { Image } from "expo-image";
import {
  BookOpen,
  Headphones,
  Images,
  Search,
  Target,
  X,
} from "lucide-react-native";

import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { getMobileActionFailureFeedback } from "../../../utils/mobileActionFailure";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { createPollingGate } from "../../../utils/pollingGate";
import { refreshMobileLibraryIndex } from "../../../currentActivity/mobileLibraryIndexActivity";
import { rgbaToken } from "../../../styles/tokens";
import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { HeaderBackButton } from "../../../components/ui";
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
import { SourceSelectorCard } from "./SourceSelectorCard";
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
  isBuiltinLocalSource,
  libraryCollectionMatchesItem,
} from "./SourcesScreen.helpers";
import {
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesBackButton,
  SourcesMessageBanner,
  SourcesPageTitle,
} from "./SourcesScreenParts";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

const LOCAL_LIBRARY_PAGE_SIZE = 36;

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

type SourcesShelfSessionState = {
  accountScopeKey: string;
  activeLibraryCollectionKey: string | null;
  activeSourceId: string | null;
  loadedLibraryCollectionKey: string | null;
  scrollOffset: number;
  sources: LocalSourceLibrarySource[];
};

let sourcesShelfSessionState: SourcesShelfSessionState | null = null;

export const resetSourcesScreenShelfSession = () => {
  sourcesShelfSessionState = null;
};

export const setSourcesScreenShelfSessionForTest = (
  state: SourcesShelfSessionState | null,
) => {
  sourcesShelfSessionState = state;
};

const mergeLocalSourceItems = (
  existing: SourceShelfItem[],
  incoming: SourceShelfItem[],
) => {
  const seen = new Set(existing.map((item) => item.item_db_id));
  return [
    ...existing,
    ...incoming.filter((item) => !seen.has(item.item_db_id)),
  ];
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

function LibraryCollectionFilter({
  action,
  activeCollectionKey,
  itemCount,
  onSelect,
  options,
  resetVersion,
}: {
  action?: ReactNode;
  activeCollectionKey: string | null;
  itemCount: number;
  onSelect: (collectionKey: string | null) => void;
  options: LibraryCollectionOption[];
  resetVersion: number;
}) {
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  if (options.length === 0 && !action) return null;

  const renderChip = ({
    count,
    key,
    label,
  }: {
    count: number;
    key: string | null;
    label: string;
  }) => {
    const active = activeCollectionKey === key;
    const countLabel = t("sources:library.itemCount", {
      count,
      formattedCount: formatter.formatNumber(count),
    });
    return (
      <Pressable
        key={key ?? "all"}
        accessibilityLabel={t("sources:library.a11y.collection", {
          label,
          count: countLabel,
        })}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={() => onSelect(key)}
        style={[
          themedStyles.collectionFilterChip,
          active
            ? themedStyles.collectionFilterChipActive
            : themedStyles.collectionFilterChipInactive,
        ]}
      >
        <Text
          className={active ? "text-text-inverse" : "text-text-secondary"}
          numberOfLines={1}
        >
          {label}
        </Text>
        <Text
          className={active ? "text-text-inverse" : "text-text-muted"}
          numberOfLines={1}
        >
          {formatter.formatNumber(count, {
            maximumFractionDigits: 1,
            notation: "compact",
          })}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={themedStyles.collectionFilterSection}>
      <ScrollView
        key={resetVersion}
        horizontal
        removeClippedSubviews={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={themedStyles.collectionFilterContent}
        testID={`library-collection-filter-scroll-${resetVersion}`}
      >
        {renderChip({
          count: itemCount,
          key: null,
          label: t("sources:library.collections.all"),
        })}
        {options.map((option) =>
          renderChip({
            count: option.count,
            key: option.key,
            label: option.label,
          }),
        )}
        {action}
      </ScrollView>
    </View>
  );
}

function LibraryShelfSearch({
  onChange,
  query,
  sourceType,
}: {
  onChange: (query: string) => void;
  query: string;
  sourceType?: SourceType;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const noun = formatShelfSearchNoun(sourceType, t);

  return (
    <View style={themedStyles.librarySearchSection}>
      <View style={themedStyles.librarySearchShell}>
        <Search color={colors.text.muted} size={17} />
        <TextInput
          accessibilityLabel={t("sources:library.search.label", { noun })}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={onChange}
          placeholder={t("sources:library.search.placeholder", { noun })}
          placeholderTextColor={colors.text.muted}
          returnKeyType="search"
          selectionColor={colors.action.primaryBg}
          style={themedStyles.librarySearchInput}
          value={query}
        />
        {query.trim() ? (
          <Pressable
            accessibilityLabel={t("sources:library.actions.clearSearch")}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => onChange("")}
            style={themedStyles.librarySearchClearButton}
          >
            <X color={colors.text.muted} size={14} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function SourceShelfDetail({
  activeSourceType,
  imageAuthToken,
  item,
  onBack,
  onOpenItem,
}: {
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  item: SourceShelfItem;
  onBack: () => void;
  onOpenItem: (item: SourceShelfItem, mode: string) => void;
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

export function SourcesScreen({
  hideBack = false,
}: {
  hideBack?: boolean;
} = {}) {
  const themedStyles = useThemedStyles(styles);
  const { surfaces } = useMobileTheme();
  const { locale, t } = useI18n();
  const router = useRouter();
  const currentUser = useCurrentUser();
  const accountScopeKey = currentUser?.id ?? "anonymous";
  const initialShelfSessionRef = useRef(
    sourcesShelfSessionState?.accountScopeKey === accountScopeKey
      ? sourcesShelfSessionState
      : null,
  );
  const accountScopeKeyRef = useRef(accountScopeKey);
  const [sources, setSources] = useState<LocalSourceLibrarySource[]>(
    () => initialShelfSessionRef.current?.sources ?? [],
  );
  const [activeSourceId, setActiveSourceId] = useState<string | null>(
    () => initialShelfSessionRef.current?.activeSourceId ?? null,
  );
  const [activeLibraryCollectionKey, setActiveLibraryCollectionKey] = useState<
    string | null
  >(() => initialShelfSessionRef.current?.activeLibraryCollectionKey ?? null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [shelfSearchQuery, setShelfSearchQuery] = useState("");
  const [loading, setLoading] = useState(
    () => !initialShelfSessionRef.current?.sources.length,
  );
  const [loadingMoreShelf, setLoadingMoreShelf] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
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
  const [loadedLibraryCollectionKey, setLoadedLibraryCollectionKey] = useState<
    string | null
  >(() => initialShelfSessionRef.current?.loadedLibraryCollectionKey ?? null);
  const [shelfAccountScopeKey, setShelfAccountScopeKey] = useState<
    string | null
  >(() => initialShelfSessionRef.current?.accountScopeKey ?? null);
  const sourceDataRequestGenerationRef = useRef(0);
  const shelfPageRequestGenerationRef = useRef(0);
  const shelfPageRequestInFlightRef = useRef(false);
  const invalidateShelfPageRequests = useCallback(() => {
    shelfPageRequestGenerationRef.current += 1;
    shelfPageRequestInFlightRef.current = false;
    setLoadingMoreShelf(false);
  }, []);
  const shelfScrollOffsetRef = useRef(
    initialShelfSessionRef.current?.scrollOffset ?? 0,
  );
  useEffect(() => {
    trackScreenView("sources");
  }, []);

  useFocusEffect(
    useCallback(() => {
      setIsSourceScreenFocused(true);
      void syncImageAuthToken();
      return () => {
        setIsSourceScreenFocused(false);
      };
    }, [syncImageAuthToken]),
  );

  const loadData = useCallback(
    async (mode: "initial" | "refresh" | "silent" = "initial") => {
      const requestGeneration = ++sourceDataRequestGenerationRef.current;
      const requestAccountScopeKey = accountScopeKeyRef.current;
      const isCurrentRequest = () =>
        sourceDataRequestGenerationRef.current === requestGeneration &&
        accountScopeKeyRef.current === requestAccountScopeKey;
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      if (mode !== "silent") setMessage(null);
      try {
        const library = await sourcesApi.getLocalSourceLibrary({
          itemsLimit: 0,
        });
        if (!isCurrentRequest()) return;
        const nextSources = Array.isArray(library.sources)
          ? library.sources.filter(isBuiltinLocalSource).map((source) => ({
              ...source,
              items: source.items,
            }))
          : [];
        setSources((current) => {
          if (mode !== "silent") return nextSources;
          return nextSources.map((nextSource) => {
            const currentSource = current.find(
              (source) => source.source_id === nextSource.source_id,
            );
            return {
              ...nextSource,
              items: nextSource.items.length
                ? nextSource.items
                : (currentSource?.items ?? []),
              library_collections: nextSource.library_collections?.length
                ? nextSource.library_collections
                : currentSource?.library_collections,
            };
          });
        });
        setShelfAccountScopeKey(requestAccountScopeKey);
        if (mode !== "silent") setLoadedLibraryCollectionKey(null);
        setActiveSourceId((current) =>
          current && nextSources.some((source) => source.source_id === current)
            ? current
            : (nextSources[0]?.source_id ?? null),
        );
      } catch (error) {
        if (isCurrentRequest()) {
          setMessage(
            getMobileActionFailureFeedback(error, {
              titleDescriptor: describeMessage(
                "sources:library.errors.sourcesTitle",
              ),
              messageDescriptor: describeMessage(
                "sources:library.errors.sourcesMessage",
              ),
            }).messageDescriptor,
          );
        }
      } finally {
        if (isCurrentRequest()) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [],
  );

  const loadSourcePage = useCallback(
    async ({
      collectionKey,
      offset,
      replace,
      sourceId,
    }: {
      collectionKey: string | null;
      offset: number;
      replace: boolean;
      sourceId: string;
    }) => {
      if (shelfPageRequestInFlightRef.current && !replace) return;
      const requestGeneration = ++shelfPageRequestGenerationRef.current;
      const isCurrentRequest = () =>
        shelfPageRequestGenerationRef.current === requestGeneration;
      shelfPageRequestInFlightRef.current = true;
      setLoadingMoreShelf(true);
      setMessage(null);
      try {
        const library = await sourcesApi.getLocalSourceLibrary({
          collectionKey,
          itemsLimit: LOCAL_LIBRARY_PAGE_SIZE,
          itemsOffset: offset,
          sourceId,
        });
        if (!isCurrentRequest()) return;
        const nextSource = Array.isArray(library.sources)
          ? library.sources.find((source) => source.source_id === sourceId)
          : null;
        if (!nextSource || !isBuiltinLocalSource(nextSource)) return;
        const nextSourceItems = nextSource.items;
        setSources((current) => {
          const nextSources = current.map((source) => {
            if (source.source_id !== sourceId) return source;
            return {
              ...source,
              ...nextSource,
              item_count:
                collectionKey == null
                  ? nextSource.item_count
                  : (source.item_count ?? nextSource.item_count),
              library_collections: nextSource.library_collections?.length
                ? nextSource.library_collections
                : source.library_collections,
              items: replace
                ? nextSourceItems
                : mergeLocalSourceItems(source.items, nextSourceItems),
            };
          });
          return nextSources.some((source) => source.source_id === sourceId)
            ? nextSources
            : [...nextSources, { ...nextSource, items: nextSourceItems }];
        });
        if (replace) setLoadedLibraryCollectionKey(collectionKey);
      } catch (error) {
        if (isCurrentRequest()) {
          setMessage(
            getMobileActionFailureFeedback(error, {
              titleDescriptor: describeMessage(
                "sources:library.errors.itemsTitle",
              ),
              messageDescriptor: describeMessage(
                "sources:library.errors.itemsMessage",
              ),
            }).messageDescriptor,
          );
        }
      } finally {
        if (isCurrentRequest()) {
          shelfPageRequestInFlightRef.current = false;
          setLoadingMoreShelf(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (accountScopeKeyRef.current === accountScopeKey) return;

    accountScopeKeyRef.current = accountScopeKey;
    sourceDataRequestGenerationRef.current += 1;
    invalidateShelfPageRequests();
    sourcesShelfSessionState = null;
    shelfScrollOffsetRef.current = 0;
    indexRefreshPollUntilRef.current = null;
    hasPendingReadingIndexesRef.current = false;
    setSources([]);
    setActiveSourceId(null);
    setActiveLibraryCollectionKey(null);
    setLoadedLibraryCollectionKey(null);
    setShelfAccountScopeKey(null);
    setSelectedItemId(null);
    setShelfSearchQuery("");
    setMessage(null);
    setIndexRefreshPollUntil(null);
    setIndexStatusProbeComplete(false);
    setLibraryCollectionFilterResetVersion((current) => current + 1);
    void loadData();
  }, [accountScopeKey, invalidateShelfPageRequests, loadData]);

  useEffect(() => {
    if (initialShelfSessionRef.current?.sources.length) return;
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (
      shelfAccountScopeKey !== accountScopeKey ||
      (sources.length === 0 && activeSourceId == null)
    ) {
      return;
    }
    sourcesShelfSessionState = {
      accountScopeKey,
      activeLibraryCollectionKey,
      activeSourceId,
      loadedLibraryCollectionKey,
      scrollOffset: shelfScrollOffsetRef.current,
      sources,
    };
  }, [
    accountScopeKey,
    activeLibraryCollectionKey,
    activeSourceId,
    loadedLibraryCollectionKey,
    shelfAccountScopeKey,
    sources,
  ]);

  const activeSource = useMemo(
    () => sources.find((source) => source.source_id === activeSourceId) ?? null,
    [activeSourceId, sources],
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

  const shelfSearch = useSourceShelfSearch({
    collectionKey: activeLibraryCollectionKey,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
    query: shelfSearchQuery,
    search: sourcesApi.getLocalSourceLibrary,
    sourceId: activeSourceId,
  });
  const filteredItems = shelfSearch.data.isActive
    ? shelfSearch.data.items
    : collectionFilteredItems;

  const aiOrganizerSource =
    activeSource?.source_id === "builtin:reading:local" &&
    activeSource.source_type === "reading" &&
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
    if (shelfSearch.data.isActive) return;
    if (
      !activeSourceId ||
      !activeSource ||
      activeSource.items.length > 0 ||
      loadingMoreShelf
    )
      return;
    if (!activeSource.has_more_items && (activeSource.item_count ?? 0) <= 0)
      return;
    void loadSourcePage({
      collectionKey: activeLibraryCollectionKey,
      offset: 0,
      replace: true,
      sourceId: activeSourceId,
    });
  }, [
    activeLibraryCollectionKey,
    activeSource,
    activeSourceId,
    loadingMoreShelf,
    loadSourcePage,
    shelfSearch.data.isActive,
  ]);

  useEffect(() => {
    if (
      activeLibraryCollectionKey &&
      !libraryCollectionOptions.some(
        (option) => option.key === activeLibraryCollectionKey,
      )
    ) {
      invalidateShelfPageRequests();
      setActiveLibraryCollectionKey(null);
    }
  }, [
    activeLibraryCollectionKey,
    invalidateShelfPageRequests,
    libraryCollectionOptions,
  ]);

  useEffect(() => {
    if (!shouldPollReadingIndex) {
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
        await loadData("silent");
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
  }, [loadData, runIndexPoll, shouldPollReadingIndex]);

  const handleSelectSource = useCallback(
    (sourceId: string) => {
      invalidateShelfPageRequests();
      shelfScrollOffsetRef.current = 0;
      setActiveSourceId(sourceId);
      setActiveLibraryCollectionKey(null);
      setLoadedLibraryCollectionKey(null);
      setSelectedItemId(null);
      setShelfSearchQuery("");
    },
    [invalidateShelfPageRequests],
  );

  const selectSourceWithMotion = useCallback(
    (sourceId: string) => {
      if (sourceId === activeSourceId) return;
      handleSelectSource(sourceId);
    },
    [activeSourceId, handleSelectSource],
  );

  const handleCoverGridSourceSwipe = useCallback(
    (releaseX: number) => {
      const activeSourceIndex = sources.findIndex(
        (source) => source.source_id === activeSourceId,
      );
      if (activeSourceIndex < 0) return;
      const nextSourceIndex = activeSourceIndex + (releaseX < 0 ? 1 : -1);
      const nextSource = sources[nextSourceIndex];
      if (!nextSource) return;
      handleSelectSource(nextSource.source_id);
    },
    [activeSourceId, handleSelectSource, sources],
  );

  const handleSelectLibraryCollection = useCallback(
    (collectionKey: string | null) => {
      invalidateShelfPageRequests();
      const nextCollection = collectionKey
        ? (libraryCollectionOptions.find(
            (option) => option.key === collectionKey,
          ) ?? null)
        : null;
      const loadedCollectionCount = nextCollection
        ? (activeSource?.items.filter((item) =>
            libraryCollectionMatchesItem(item, nextCollection),
          ).length ?? 0)
        : (activeSource?.items.length ?? 0);
      const shouldReloadPage =
        collectionKey == null
          ? loadedLibraryCollectionKey != null
          : Boolean(
              activeSource?.has_more_items ||
              (nextCollection && loadedCollectionCount < nextCollection.count),
            );
      shelfScrollOffsetRef.current = 0;
      setActiveLibraryCollectionKey(collectionKey);
      setSelectedItemId(null);
      if (activeSourceId && shouldReloadPage) {
        void loadSourcePage({
          collectionKey,
          offset: 0,
          replace: true,
          sourceId: activeSourceId,
        });
      }
    },
    [
      activeSource,
      activeSourceId,
      libraryCollectionOptions,
      loadedLibraryCollectionKey,
      invalidateShelfPageRequests,
      loadSourcePage,
    ],
  );

  const handleLoadMoreShelfItems = useCallback(() => {
    if (shelfSearch.data.isActive) {
      void shelfSearch.actions.loadMore();
      return;
    }
    if (
      !activeSourceId ||
      !activeSource ||
      loadingMoreShelf ||
      !activeSource.has_more_items
    )
      return;
    void loadSourcePage({
      collectionKey: activeLibraryCollectionKey,
      offset: activeSource.items.length,
      replace: false,
      sourceId: activeSourceId,
    });
  }, [
    activeLibraryCollectionKey,
    activeSource,
    activeSourceId,
    loadingMoreShelf,
    loadSourcePage,
    shelfSearch.actions,
    shelfSearch.data.isActive,
  ]);

  const handleShelfScrollOffsetChange = useCallback((offsetY: number) => {
    shelfScrollOffsetRef.current = offsetY;
    if (sourcesShelfSessionState) {
      sourcesShelfSessionState = {
        ...sourcesShelfSessionState,
        scrollOffset: offsetY,
      };
    }
  }, []);

  const handleBackFromDetail = useCallback(() => {
    setSelectedItemId(null);
  }, []);

  useNavBackHandler({
    enabled: selectedItem != null,
    onBack: handleBackFromDetail,
  });

  const handleRefreshShelf = useCallback(async () => {
    invalidateShelfPageRequests();
    setRefreshing(true);
    setMessage(null);
    try {
      await refreshMobileLibraryIndex({ scope: "reading", wait: false });
      setIndexRefreshPollUntil(
        Date.now() + READING_INDEX_REFRESH_POLL_WINDOW_MS,
      );
      await loadData("refresh");
    } catch (error) {
      setMessage(
        getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage(
              "sources:library.errors.refreshTitle",
            ),
            messageDescriptor: describeMessage(
              "sources:library.errors.refreshMessage",
            ),
          },
          { operation: "source_library.refresh" },
        ).messageDescriptor,
      );
    } finally {
      setRefreshing(false);
    }
  }, [invalidateShelfPageRequests, loadData]);

  const handleLibraryCollectionsApplied = useCallback(async () => {
    invalidateShelfPageRequests();
    shelfScrollOffsetRef.current = 0;
    setActiveLibraryCollectionKey(null);
    setLoadedLibraryCollectionKey(null);
    setSelectedItemId(null);
    setShelfSearchQuery("");
    setMessage(null);
    setLibraryCollectionFilterResetVersion((current) => current + 1);
    await loadData("silent");
  }, [invalidateShelfPageRequests, loadData]);

  const handleSelectItem = useCallback(
    (item: SourceShelfItem) => {
      if (activeSource?.source_type === "visual-reading") {
        const isPdfItem = isPdfShelfItem(item);
        const targetPath = isPdfItem
          ? `/pdf/${encodeURIComponent(item.item_id)}`
          : `/comic/${encodeURIComponent(item.item_id)}`;
        trackEvent({
          event_name: "sources_open_item",
          module: "sources",
          action: "open_item",
          source_type: isPdfItem ? "pdf" : "visual_reading",
          content_id: item.item_id,
          attributes: { target_path: targetPath },
        });
        router.push(targetPath as never);
        libraryActivity.itemOpened({
          sourceId: "mobile:source-library",
          resource: toLibraryItemActivityResource(
            item,
            isPdfItem ? "pdf" : "comic",
          ),
          librarySource: {
            id: activeSource.source_id,
            title: activeSource.title,
            type: activeSource.source_type,
          },
          mode: isPdfItem ? "pdf" : "visual-reading",
        });
        return;
      }
      setSelectedItemId(item.item_db_id);
    },
    [activeSource, router],
  );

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
        const data = await sourcesApi.openItem(item.item_db_id, mode);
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

  const header = (
    <>
      {hideBack ? null : <SourcesBackButton onPress={() => router.back()} />}
      <SourcesPageTitle
        isRefreshPending={refreshing}
        onRefresh={() => void handleRefreshShelf()}
      />
      <SourcesMessageBanner message={message} />
      {sources.length > 0 ? (
        <SourceSelectorCard
          activeSource={activeSource}
          sources={sources}
          onSelectSource={selectSourceWithMotion}
        />
      ) : null}
      {activeSource ? (
        <LibraryShelfSearch
          onChange={setShelfSearchQuery}
          query={shelfSearchQuery}
          sourceType={activeSource.source_type}
        />
      ) : null}
      <LibraryCollectionFilter
        action={
          aiOrganizerSource ? (
            <LibraryCollectionOrganizer
              onApplied={handleLibraryCollectionsApplied}
              source={aiOrganizerSource}
            />
          ) : undefined
        }
        activeCollectionKey={activeLibraryCollectionKey}
        itemCount={activeSource?.item_count ?? activeSource?.items.length ?? 0}
        onSelect={handleSelectLibraryCollection}
        options={libraryCollectionOptions}
        resetVersion={libraryCollectionFilterResetVersion}
      />
    </>
  );

  return (
    <SafeAreaView
      edges={hideBack ? ["top", "left", "right"] : undefined}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <MobileNavBackdrop />
      <View style={themedStyles.pageShell}>
        {loading ? (
          <LoadingSourcesCard />
        ) : sources.length === 0 ? (
          <View style={themedStyles.foregroundLayer} className="px-4 pt-4">
            {hideBack ? null : (
              <SourcesBackButton onPress={() => router.back()} />
            )}
            <SourcesPageTitle
              isRefreshPending={refreshing}
              onRefresh={() => void handleRefreshShelf()}
            />
            <SourcesMessageBanner message={message} />
            <EmptySourcesPrompt />
          </View>
        ) : (
          <View style={themedStyles.foregroundLayer}>
            <View
              testID="source-shelf-pager"
              style={themedStyles.sourcePagerViewport}
            >
              <SourceShelfGrid
                activeSourceType={activeSource?.source_type}
                contentContainerStyle={pageContentContainerStyle}
                emptyMessage={
                  shelfSearchQuery.trim()
                    ? `${t("sources:library.search.noneTitle", {
                        noun: formatShelfSearchNoun(
                          activeSource?.source_type,
                          t,
                        ),
                      })}. ${t("sources:library.search.noneMessage")}`
                    : undefined
                }
                imageAuthToken={imageAuthToken}
                initialScrollOffset={shelfScrollOffsetRef.current}
                isLoading={
                  refreshing ||
                  (shelfSearch.data.isActive
                    ? shelfSearch.data.isInitialLoading
                    : loadingMoreShelf)
                }
                items={filteredItems}
                ListHeaderComponent={header}
                loadingMessage={
                  shelfSearch.data.isActive
                    ? t("sources:library.search.loading")
                    : undefined
                }
                onEndReached={handleLoadMoreShelfItems}
                onHorizontalSourceSwipe={handleCoverGridSourceSwipe}
                onScrollOffsetChange={handleShelfScrollOffsetChange}
                onSelectItem={handleSelectItem}
              />
            </View>
            {selectedItem ? (
              <View style={themedStyles.detailOverlay}>
                <SourceShelfDetail
                  activeSourceType={activeSource?.source_type}
                  imageAuthToken={imageAuthToken}
                  item={selectedItem}
                  onBack={handleBackFromDetail}
                  onOpenItem={(item, mode) => void openItem(item, mode)}
                />
              </View>
            ) : null}
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

export default function SourcesRoute() {
  return <SourcesScreen />;
}
