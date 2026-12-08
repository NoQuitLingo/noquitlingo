/** @jsxImportSource react */
// List cells are styled explicitly; don't wrap each native child in CSS interop.
import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import {
  Gesture,
  GestureDetector,
  type PanGesture,
} from "react-native-gesture-handler";
import {
  measure,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import {
  authService,
  type ReviewWorkspaceBook,
  type ReviewWorkspaceEntry,
  type ReviewWorkspaceScope,
  type ReviewWorkspaceSource,
  type ReviewWorkspaceUnit,
} from "@lumoralingo/api";
import {
  getPodcastReviewClipId,
  parseReviewBrowseLocation,
  reviewBrowseHref,
  reviewChapterParams,
  reviewPodcastParams,
  resolveReviewWorkspaceTask,
  useReviewBrowseReadModel,
  useReviewBrowseCheckpoint,
  useCacheAdmission,
  type ReviewBrowseLocation,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { message as describeMessage } from "@lumoralingo/i18n";
import {
  BookOpen,
  Headphones,
  Search,
  LayoutList,
  List,
  ChevronDown,
  ChevronRight,
  X,
} from "lucide-react-native";
import { FocusedScreenContent } from "../../../navigation/FocusedScreenContent";
import {
  ReviewPodcastUploadStatus,
  usePodcastClipUploadStatus,
  type PodcastClipUploadStatus,
} from "../ReviewPodcastUploadStatus";
import { useFocusedActivitySource } from "../../../currentActivity/useFocusedActivitySource";
import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import { mobileRoutes } from "../../../navigation/routes";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import {
  MobileTopTabPager,
  type MobileTopTabLayout,
} from "../../../components/ui/MobileTopTabPager";
import { ReadFailureRow } from "../../../components/ui/ReadFailureRow";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { resolveSourceCoverUrl } from "../../sources/sourceCoverUrl";
import { ReviewSourceIndex, useReviewIndexRail } from "../ReviewSourceIndex";
import { ReviewRailViewport } from "../ReviewRailViewport";
import { createReviewRailPreview } from "../reviewRailPreview";
import { ReviewRailCoverHandoff } from "../reviewRailCoverHandoff";
import {
  reviewSourceRowId,
  reviewBrowseRows,
  type ReviewBrowseRow,
} from "../reviewBrowseRows";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { rgbaToken } from "../../../styles/tokens";

const SOURCE_PAGE_SIZE = 6;
const BROWSE_BATCH_SIZE = 6;
const SCRUB_HEAD_ROWS = 2; // First source and its first chapter (or the next source).
const MIN_BROWSE_ROW_HEIGHT = 52;
const EMPTY_UNITS: ReviewWorkspaceUnit[] = [];
const noAction = () => {}; // Read-only native rail panes have no action owner.
type ReviewCategory = ReviewBrowseLocation["category"];
type ReviewPageEntry = {
  revision: number;
  location?: ReviewBrowseLocation;
  restore?: boolean;
};

export function ReviewHubLoadingState() {
  const { colors } = useMobileTheme();
  return (
    <ActivityIndicator style={{ margin: 32 }} color={colors.text.primary} />
  );
}
const SourceHeader = memo(function SourceHeader({
  unit,
  source,
  entryCount,
  expanded,
  active,
  disabled,
  coverHandoff,
  previewInitial,
  onExpand,
}: {
  unit: ReviewWorkspaceUnit;
  coverHandoff: ReviewRailCoverHandoff;
  previewInitial?: string;
  source?: Partial<
    Pick<ReviewWorkspaceSource, "material_status" | "cover_url">
  >;
  entryCount: number;
  expanded: boolean;
  active: boolean;
  disabled: boolean;
  onExpand: (id: string) => void;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const unresolved =
    source?.material_status === "unresolved" ||
    (source?.material_status === undefined &&
      unit.source_id === "historical:reading");
  const title = unresolved
    ? t("learning:reviewWorkspace.unresolvedTitle")
    : unit.source_title;
  const coverUri = resolveSourceCoverUrl(source?.cover_url ?? unit.cover_url);
  const cover = useMemo(
    () => coverHandoff.header(unit.source_id, coverUri, previewInitial),
    [coverHandoff, unit.source_id, coverUri, previewInitial],
  );
  useLayoutEffect(cover.mount, [cover]);
  const isPodcast = unit.source_type === "podcast";
  const savedCount = t("podcast:review.activity.savedCount", {
    number: formatter.formatNumber(entryCount),
  });
  const coverHeight = isPodcast ? 56 : 80;
  const CoverIcon = isPodcast ? Headphones : BookOpen;
  return (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ expanded, disabled }}
      disabled={disabled}
      onLayout={cover.onLayout}
      accessibilityValue={{
        text: isPodcast
          ? savedCount
          : t("learning:reviewWorkspace.entries", { count: entryCount }),
      }}
      onPress={() => onExpand(reviewSourceRowId(unit.source_id))}
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: coverHeight + 16,
        gap: 8,
        paddingHorizontal: 6,
        paddingVertical: 8,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.border.subtle,
        // Units scroll behind the native sticky header.
        backgroundColor: colors.surface.canvas,
      }}
    >
      <View
        style={{
          width: 56,
          height: coverHeight,
          borderRadius: 8,
          borderCurve: "continuous",
          backgroundColor: colors.surface.raised,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        {coverUri ? (
          <CachedCoverImage
            source={{ uri: coverUri }}
            onDisplayReset={cover.onDisplayReset}
            onDisplay={cover.onDisplay}
            onUnavailable={cover.onUnavailable}
            cacheOnly={!active}
            contentFit="cover"
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              start: 0,
              end: 0,
            }}
          />
        ) : (
          <CoverIcon size={22} color={colors.text.muted} />
        )}
        {!isPodcast && (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              bottom: 2,
              end: 2,
              minWidth: 18,
              minHeight: 18,
              maxWidth: 52,
              paddingHorizontal: 4,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 5,
              backgroundColor: colors.action.primaryBg,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                color: colors.action.primaryFg,
                fontSize: 11,
                lineHeight: 14,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {formatter.formatNumber(entryCount, {
                notation: "compact",
                maximumFractionDigits: 1,
              })}
            </Text>
          </View>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={4}
          ellipsizeMode="tail"
          style={{
            color: colors.text.primary,
            fontSize: 14,
            lineHeight: 20,
            fontWeight: "600",
          }}
        >
          {title}
        </Text>
        {isPodcast && (
          <Text style={{ color: colors.text.secondary, fontSize: 12 }}>
            {savedCount}
          </Text>
        )}
      </View>
      {expanded ? (
        <ChevronDown size={18} color={colors.text.secondary} />
      ) : (
        <ChevronRight size={18} color={colors.text.secondary} />
      )}
    </Pressable>
  );
});

const UnitRow = memo(function UnitRow({
  unit,
  scope,
  density,
  expanded,
  lastInSource,
  active,
  disabled,
  onExpand,
  onOpen,
}: {
  unit: ReviewWorkspaceUnit;
  scope: ReviewWorkspaceScope;
  density: string;
  expanded: boolean;
  lastInSource: boolean;
  active: boolean;
  disabled: boolean;
  onExpand: (id: string) => void;
  onOpen: (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => void;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const unresolved = unit.material_status === "unresolved";
  const title = unresolved
    ? t("learning:reviewWorkspace.unresolvedTitle")
    : unit.title;
  const count = formatter.formatNumber(unit.entry_count);
  const savedCount =
    unit.source_type === "podcast"
      ? t("podcast:review.activity.savedCount", { number: count })
      : undefined;
  return (
    <View
      style={{
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.border.subtle,
        backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.4),
        marginBottom: lastInSource ? 12 : 0,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingStart: 16,
          paddingEnd: 4,
          gap: 10,
        }}
      >
        <View style={{ flex: 1 }}>
          <Pressable
            onPress={() => (unresolved ? onExpand(unit.id) : onOpen(unit))}
            accessibilityRole="button"
            accessibilityState={{
              disabled,
              ...(unresolved ? { expanded } : {}),
            }}
            disabled={disabled}
            style={{
              minHeight: MIN_BROWSE_ROW_HEIGHT,
              justifyContent: "center",
              paddingVertical: 14,
            }}
          >
            <Text
              style={{
                color: colors.text.primary,
                fontSize: 14,
                fontWeight: "400",
                lineHeight: 21,
              }}
            >
              {title}
            </Text>
          </Pressable>
          {unresolved ? (
            <Text
              style={{
                color: colors.text.secondary,
                fontSize: 13,
                lineHeight: 22,
                marginTop: 8,
              }}
            >
              {t("learning:reviewWorkspace.unresolvedMessage")}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessible
          accessibilityRole="button"
          accessibilityLabel={
            unit.source_type === "podcast"
              ? `${t("podcast:review.title")} · ${title}`
              : t("learning:reviewWorkspace.agendaForChapter", { title })
          }
          accessibilityState={{ expanded, disabled }}
          disabled={disabled}
          accessibilityValue={{
            text:
              savedCount ??
              t("learning:reviewWorkspace.entries", {
                count: unit.entry_count,
              }),
          }}
          onPress={() => onExpand(unit.id)}
          style={{
            minWidth: 52,
            minHeight: 48,
            paddingHorizontal: 8,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 6,
          }}
        >
          <Text
            style={{
              color: colors.text.muted,
              fontSize: 12,
              fontVariant: ["tabular-nums"],
            }}
          >
            {savedCount ?? count}
          </Text>
          {expanded ? (
            <ChevronDown size={16} color={colors.text.secondary} />
          ) : (
            <ChevronRight size={16} color={colors.text.secondary} />
          )}
        </Pressable>
      </View>
      {density === "context" && !expanded && unit.preview ? (
        <Pressable
          disabled={disabled}
          onPress={() => (unresolved ? onExpand(unit.id) : onOpen(unit))}
          style={{ paddingHorizontal: 12, paddingBottom: 12 }}
        >
          <Text
            numberOfLines={2}
            style={{
              color: colors.text.secondary,
              fontSize: 13,
              lineHeight: 22,
            }}
          >
            {unit.preview}
          </Text>
        </Pressable>
      ) : null}
      {expanded ? (
        <UnitEntries
          unit={unit}
          scope={scope}
          density={density}
          active={active}
          disabled={disabled}
          onOpen={onOpen}
        />
      ) : null}
    </View>
  );
});

function UnitEntries({
  unit,
  scope,
  density,
  active,
  disabled,
  onOpen,
}: {
  unit: ReviewWorkspaceUnit;
  scope: ReviewWorkspaceScope;
  density: string;
  active: boolean;
  disabled: boolean;
  onOpen: (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const entries = useReviewBrowseReadModel({
    cache: getMobileClientCache(),
    view: "entries",
    scope: { ...scope, unit_id: unit.id },
    active,
  });
  return (
    <View
      style={{
        borderTopWidth: 1,
        borderColor: colors.border.default,
        paddingHorizontal: 12,
      }}
    >
      {entries.data.items.map((entry) => {
        const evidenceOnly =
          unit.material_status === "unresolved" ||
          entry.material_status === "unresolved";
        const Row = evidenceOnly ? View : Pressable;
        return (
          <Row
            key={entry.id}
            accessibilityState={evidenceOnly ? undefined : { disabled }}
            onPress={
              evidenceOnly || disabled ? undefined : () => onOpen(unit, entry)
            }
            style={{
              paddingVertical: 12,
              borderBottomWidth: 0.5,
              borderColor: colors.border.default,
            }}
          >
            <Text
              style={{
                color: colors.text.primary,
                fontSize: 14,
                fontWeight: "500",
              }}
            >
              {entry.text}
            </Text>
            {(evidenceOnly || density === "context") &&
            entry.text !== entry.context ? (
              <Text
                numberOfLines={evidenceOnly ? undefined : 2}
                style={{
                  color: colors.text.secondary,
                  fontSize: 12,
                  lineHeight: 20,
                  marginTop: 4,
                }}
              >
                {entry.context}
              </Text>
            ) : null}
          </Row>
        );
      })}
      {entries.data.hasMore ? (
        <Pressable
          disabled={disabled}
          onPress={entries.actions.loadMore}
          style={{ padding: 12 }}
        >
          <Text style={{ color: colors.text.muted }}>
            {t("learning:reviewWorkspace.loadMore")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function parseMobileReviewBrowseLocation(params: Record<string, unknown>) {
  return parseReviewBrowseLocation({
    ...params,
    density: params.density === "context" ? "context" : "compact",
  });
}

function reviewReturnHref(location: ReviewBrowseLocation) {
  // Shared links omit Web's context default; Mobile must preserve it explicitly.
  const density = location.density === "context" ? "&density=context" : "";
  return `${reviewBrowseHref(location)}${density}&restore=1`;
}

export default function ReviewHubScreen() {
  const admission = useCacheAdmission(getMobileClientCache());
  return (
    <FocusedScreenContent
      key={JSON.stringify([admission.scope, admission.epoch])}
    >
      <ScopedReviewHubScreen />
    </FocusedScreenContent>
  );
}
function ScopedReviewHubScreen() {
  const focused = useIsFocused();
  const params = useLocalSearchParams();
  const { t } = useI18n();
  const location = parseMobileReviewBrowseLocation(params);
  const restore = params.restore === "1";
  const routeKey = JSON.stringify([location, restore]);
  const lastRoute = useRef(routeKey);
  const [activeTab, setActiveTab] = useState(location.category);
  const uploadStatus = usePodcastClipUploadStatus(
    focused && activeTab === "podcast",
  );
  const selectedTab = useRef(location.category);
  const visitedTabs = useRef(new Set([location.category]));
  const [density, setDensity] = useState(location.density);
  const [navigationRequest, setNavigationRequest] = useState<{
    tab: ReviewCategory;
  }>();
  const [entries, setEntries] = useState<
    Partial<Record<ReviewCategory, ReviewPageEntry>>
  >(() => ({ [location.category]: { revision: 0, location, restore } }));
  const [searching, setSearching] = useState(false);
  const dismissSearch = useCallback(() => {
    Keyboard.dismiss();
    setSearching(false);
  }, []);
  useEffect(() => {
    if (!searching) return;
    const subscription = Keyboard.addListener("keyboardDidHide", dismissSearch);
    return () => subscription.remove();
  }, [searching, dismissSearch]);
  useEffect(() => {
    if (!focused) setSearching(false);
  }, [focused]);

  const resetPage = useCallback(
    (category: ReviewCategory, entry?: Omit<ReviewPageEntry, "revision">) => {
      setEntries((previous) => ({
        ...previous,
        [category]: {
          ...entry,
          revision: (previous[category]?.revision ?? 0) + 1,
        },
      }));
    },
    [],
  );
  useEffect(() => {
    if (lastRoute.current === routeKey) return;
    lastRoute.current = routeKey;
    dismissSearch();
    selectedTab.current = location.category;
    visitedTabs.current.add(location.category);
    setActiveTab(location.category);
    setDensity(location.density);
    resetPage(location.category, { location, restore });
    setNavigationRequest({ tab: location.category });
  }, [routeKey, location, restore, dismissSearch, resetPage]);
  const changeTab = useCallback(
    (tab: string) => {
      const category = tab as ReviewCategory;
      dismissSearch();
      if (selectedTab.current === category) resetPage(category);
      selectedTab.current = category;
      visitedTabs.current.add(category);
      setActiveTab(category);
    },
    [dismissSearch, resetPage],
  );
  const settleTab = useCallback(
    (tab: string) => {
      const other = tab === "reading" ? "podcast" : "reading";
      // Keep the departing list intact until it has moved out of the viewport.
      if (visitedTabs.current.delete(other)) resetPage(other);
    },
    [resetPage],
  );
  const tabs = useMemo(
    () => [
      {
        key: "reading",
        label: t("learning:reviewWorkspace.reading"),
        Icon: BookOpen,
      },
      {
        key: "podcast",
        label: t("learning:reviewWorkspace.podcast"),
        Icon: Headphones,
      },
    ],
    [t],
  );
  const readingRail = useReviewIndexRail();
  const podcastRail = useReviewIndexRail();
  const swipeBlocked = useSharedValue(false);
  const onTouchesDown = useCallback<Parameters<PanGesture["onTouchesDown"]>[0]>(
    (event, manager) => {
      "worklet";
      const touch = event.allTouches[0];
      if (!focused || swipeBlocked.get() || !touch) {
        manager.fail();
        return;
      }
      // The alphabet owns drags that start on it, even if they continue into
      // the list. Both rails can be visible during an interrupted swipe.
      for (const { ref, attached } of [readingRail, podcastRail]) {
        if (!attached.get()) continue;
        const bounds = measure(ref);
        if (
          bounds &&
          touch.absoluteX >= bounds.pageX &&
          touch.absoluteX < bounds.pageX + bounds.width &&
          touch.absoluteY >= bounds.pageY &&
          touch.absoluteY < bounds.pageY + bounds.height
        ) {
          manager.fail();
          return;
        }
      }
    },
    [focused, podcastRail, readingRail, swipeBlocked],
  );
  const renderPage = useCallback(
    (tab: string, _minimumHeight?: number, swipeGesture?: PanGesture) => {
      const category = tab as ReviewCategory;
      const entry = entries[category];
      const pageFocused = focused && activeTab === category;
      return (
        <ReviewCategoryPage
          key={entry?.revision ?? 0}
          category={category}
          entry={entry}
          density={density}
          setDensity={setDensity}
          focused={pageFocused}
          uploadStatus={category === "podcast" ? uploadStatus : null}
          searching={pageFocused && searching}
          setSearching={setSearching}
          dismissSearch={dismissSearch}
          rail={category === "reading" ? readingRail : podcastRail}
          swipeBlocked={swipeBlocked}
          swipeGesture={swipeGesture}
        />
      );
    },
    [
      activeTab,
      density,
      dismissSearch,
      entries,
      focused,
      podcastRail,
      readingRail,
      searching,
      swipeBlocked,
      uploadStatus,
    ],
  );
  const renderLayout = useCallback(
    ({ tabBar, viewport }: MobileTopTabLayout) => (
      <>
        <View onTouchStart={dismissSearch}>{tabBar}</View>
        {viewport}
      </>
    ),
    [dismissSearch],
  );
  return (
    <MobileTabScreen testID="review-workspace">
      <MobileTopTabPager
        tabs={tabs}
        activeTab={activeTab}
        navigationRequest={navigationRequest}
        onTabChange={changeTab}
        onTabSettled={settleTab}
        onTouchesDown={onTouchesDown}
        renderPage={renderPage}
        renderLayout={renderLayout}
        testIDPrefix="review"
      />
    </MobileTabScreen>
  );
}

const ReviewCategoryPage = memo(function ReviewCategoryPage({
  category,
  entry,
  density,
  setDensity,
  focused,
  uploadStatus,
  searching,
  setSearching,
  dismissSearch,
  rail,
  swipeBlocked,
  swipeGesture,
}: {
  category: ReviewCategory;
  entry?: ReviewPageEntry;
  density: ReviewBrowseLocation["density"];
  setDensity: (density: ReviewBrowseLocation["density"]) => void;
  focused: boolean;
  uploadStatus: PodcastClipUploadStatus | null;
  searching: boolean;
  setSearching: (searching: boolean) => void;
  dismissSearch: () => void;
  rail: ReturnType<typeof useReviewIndexRail>;
  swipeBlocked: SharedValue<boolean>;
  swipeGesture?: PanGesture;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const cache = getMobileClientCache();
  const [browseLocation, setValue] = useState<ReviewBrowseLocation>(
    () => entry?.location ?? { category, density, query: "", view: "chapters" },
  );
  const value = { ...browseLocation, density };
  // A rail preview changes the displayed group, not the saved browse location.
  const [preview] = useState(createReviewRailPreview);
  // A prepared-to-prepared move changes only the strip, not the real list.
  const [scrub, setScrub] = useState<
    "native" | { initial: string; fillViewport: boolean } | null
  >(null);
  const nativePreview = scrub === "native";
  const listScrubInitial = scrub && scrub !== "native" ? scrub.initial : null;
  const prepared = useRef("");
  const onPrepared = useCallback(
    (order: string) => {
      prepared.current = order;
      const initial = preview.get();
      if (initial && !order.includes(initial)) {
        setScrub((current) =>
          current === "native" ? { initial, fillViewport: false } : current,
        );
      }
    },
    [preview],
  );
  const previewInitial = useCallback(
    (initial: string | null) => {
      preview.set(initial);
      if (initial === null) setScrub(null);
      else
        startTransition(() =>
          setScrub(
            prepared.current.includes(initial)
              ? "native"
              : { initial, fillViewport: false },
          ),
        );
    },
    [preview],
  );
  const selectedInitial = value.source ? undefined : value.initial;
  // Resident letters already have real native rows. Don't rebuild an invisible
  // FlatList behind each detent; only a cold/incomplete bucket needs to seek.
  const initial = listScrubInitial ?? selectedInitial;
  const sourceId = listScrubInitial ? undefined : value.source;
  const previewingGroup =
    listScrubInitial !== null && listScrubInitial !== selectedInitial;
  const [query, setQuery] = useState(value.query);
  const hasSearchTerm = query.length > 0;
  const showSearchField = searching || hasSearchTerm;
  const [chooser, setChooser] = useState(false);
  const [chosenSource, setChosenSource] = useState<{
    id: string;
    title: string;
    material_status?: ReviewWorkspaceSource["material_status"];
  } | null>(null);
  const hasPresentedUnits = useRef(false);
  const lastCatalog = useRef<{
    category: ReviewCategory;
    query: string;
    books: ReviewWorkspaceBook[];
    counts?: Record<string, number>;
    hasMore: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    if (focused) swipeBlocked.set(chooser || busy);
  }, [busy, chooser, focused, swipeBlocked]);
  const focusGeneration = useRef(0);
  useLayoutEffect(
    () => () => {
      focusGeneration.current += 1;
    },
    [focused],
  );
  const listGesture = useMemo(
    () =>
      Gesture.Native().requireExternalGestureToFail(
        ...(swipeGesture ? [swipeGesture] : []),
      ),
    [swipeGesture],
  );
  const [expanded, setExpanded] = useState<string[]>([]);
  const expandSource = useCallback((sourceId: string) => {
    const id = reviewSourceRowId(sourceId);
    setExpanded((ids) => (ids.includes(id) ? ids : [...ids, id]));
  }, []);
  const browseState = useRef({ value, expanded });
  browseState.current = { value, expanded };
  const openChooser = useCallback(() => {
    dismissSearch();
    setChooser(true);
  }, [dismissSearch]);
  const closeChooser = useCallback(() => setChooser(false), []);
  const list = useRef<FlatList<ReviewBrowseRow>>(null);
  const viewport = useRef<View>(null);
  const [viewportHeight, setViewportHeight] = useState(0);
  const viewportRows = viewportHeight
    ? Math.max(
        SCRUB_HEAD_ROWS,
        Math.ceil(viewportHeight / MIN_BROWSE_ROW_HEIGHT),
      )
    : BROWSE_BATCH_SIZE;
  const checkpoint = useReviewBrowseCheckpoint(cache, value);
  // Only an explicit chapter/session return restores a saved list position.
  // A fresh tab visit must not fetch extra pages to reach an old scroll anchor.
  const restoreIdentity = useRef(entry?.restore ? checkpoint.identity : null);
  const restored = useRef<string | null>(null);
  const [paginationScope, setPaginationScope] = useState<string | null>(null);
  useEffect(() => setPaginationScope(null), [checkpoint.identity]);
  const offset = useRef(0);
  const beforeScrubOffset = useRef<number | null>(null);
  useLayoutEffect(() => {
    // A prepared page has its own native offset. Don't disturb the committed
    // list underneath it; cancel can uncover that exact scroll position.
    if (listScrubInitial !== null) {
      beforeScrubOffset.current ??= offset.current;
      if (offset.current !== 0)
        list.current?.scrollToOffset({ offset: 0, animated: false });
    } else if (beforeScrubOffset.current !== null) {
      list.current?.scrollToOffset({
        offset: beforeScrubOffset.current,
        animated: false,
      });
      beforeScrubOffset.current = null;
    }
  }, [listScrubInitial]);
  const anchor = useRef<string | undefined>(undefined);
  const visibleCards = useRef(new Map<string, View>());
  const densityAnchor = useRef<{
    id: string;
    index: number;
    y: number;
    scope: string;
  } | null>(null);
  const rowIds = useRef<string[]>([]);
  const expandedSourcePositions = useRef(
    new Map<string, { offset: number; scope: string }>(),
  );
  const [stickyHeaderResets, setStickyHeaderResets] = useState(
    () => new Map<string, number>(),
  );
  // A compact list may clamp at its end. Keep the requested content anchor
  // across toggles until an actual drag establishes a new reading position.
  const retainedDensityAnchor = useRef<typeof densityAnchor.current>(null);
  const alignDensityAnchor = useCallback(() => {
    const pending = densityAnchor.current;
    if (!pending || pending.scope !== checkpoint.identity) return;
    viewport.current?.measureInWindow((_x, top) => {
      if (densityAnchor.current !== pending) return;
      const index = rowIds.current.indexOf(pending.id);
      if (index < 0) return;
      densityAnchor.current = null;
      list.current?.scrollToIndex({
        index,
        viewPosition: 0,
        viewOffset: pending.y - top,
        animated: false,
      });
    });
  }, [checkpoint.identity]);
  // Native content-size notification follows the cell measurements. Align once
  // from FlatList's updated metrics; competing native offset compensation can
  // otherwise apply the density delta a second time.
  const densityFrame = useRef<ReturnType<typeof requestAnimationFrame> | null>(
    null,
  );
  const scheduleDensityAlignment = useCallback(() => {
    if (!densityAnchor.current) return;
    if (densityFrame.current !== null)
      cancelAnimationFrame(densityFrame.current);
    densityFrame.current = requestAnimationFrame(alignDensityAnchor);
  }, [alignDensityAnchor]);
  useEffect(
    () => () => {
      if (densityFrame.current !== null)
        cancelAnimationFrame(densityFrame.current);
    },
    [],
  );
  const changeDensity = (density: ReviewBrowseLocation["density"]) => {
    if (density === value.density) return;
    if (retainedDensityAnchor.current?.scope === checkpoint.identity) {
      densityAnchor.current = retainedDensityAnchor.current;
      setDensity(density);
      return;
    }
    const id = anchor.current;
    const node = id ? visibleCards.current.get(id) : undefined;
    if (!node || !id) {
      setDensity(density);
      return;
    }
    const current = authService.captureLocalAdmissionGuard();
    const generation = focusGeneration.current;
    node.measureInWindow((_x, y) => {
      if (!current() || generation !== focusGeneration.current) return;
      densityAnchor.current = {
        id,
        index: rowIds.current.indexOf(id),
        y,
        scope: checkpoint.identity,
      };
      retainedDensityAnchor.current = densityAnchor.current;
      setDensity(density);
    });
  };
  const viewability = useRef({ viewAreaCoveragePercentThreshold: 10 });
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { item: ReviewBrowseRow }[] }) => {
      anchor.current = viewableItems[0]?.item.id;
    },
  ).current;
  const scope = useMemo(
    () => ({
      category: value.category,
      source_id: sourceId,
      query: value.query,
    }),
    [value.category, sourceId, value.query],
  );
  const sources = useReviewBrowseReadModel({
    cache,
    view: "sources",
    scope: { category: value.category },
    // The directory supplies alphabet counts and covers for the source rows.
    pageSize: 32,
    active: focused,
  });
  const browse = useReviewBrowseReadModel({
    cache,
    view: "books",
    scope,
    active: focused,
    pageSize: SOURCE_PAGE_SIZE,
  });
  const restricted = browse.data.availability === "restricted";
  const appliedSearch = Boolean(value.query.trim());
  const hasSearch = Boolean(query.trim());
  const matchingInitials =
    appliedSearch && Object.keys(browse.data.initials).length > 0
      ? browse.data.initials
      : undefined;
  const editingQuery = query !== value.query;
  const searchRailPending =
    (hasSearch || appliedSearch) &&
    (editingQuery || browse.data.value === undefined);
  // A new query has its own read scope. Keep the last painted colors while it
  // loads, without treating those counts as current rows or allowing a pick.
  const lastSearchInitials = useRef<typeof matchingInitials>(undefined);
  const visibleSearchInitials =
    !hasSearch || restricted
      ? undefined
      : searchRailPending
        ? lastSearchInitials.current
        : matchingInitials;
  useLayoutEffect(() => {
    lastSearchInitials.current = visibleSearchInitials;
  }, [visibleSearchInitials]);
  const matchingRows = useMemo(
    () =>
      initial
        ? browse.data.items.filter((row) => row.index_initial === initial)
        : browse.data.items,
    [initial, browse.data.items],
  );
  const bucketCount =
    initial && (matchingInitials || sources.data.version)
      ? ((matchingInitials ?? sources.data.initials)[initial] ?? 0)
      : undefined;
  const hasMore = browse.data.hasMore && matchingRows.length !== bucketCount;
  const seekingLetterPage = Boolean(
    initial && hasMore && matchingRows.length < SOURCE_PAGE_SIZE,
  );
  const { loadMore } = browse.actions;
  const {
    isLoading,
    isRefreshing,
    isLoadingMore,
    isDeferred,
    error,
    paginationError,
    availability,
  } = browse.data;
  // Keep the last published list (including its nested entry scope) during a
  // query-only transition. The exact read still owns actions and page coverage.
  const lastBrowse = useRef<{
    scope: typeof scope;
    initial: typeof initial;
    items: ReviewWorkspaceUnit[];
    hasMore: boolean;
  } | null>(null);
  const previousBrowse = lastBrowse.current;
  const sameSelection =
    previousBrowse?.scope.source_id === scope.source_id &&
    previousBrowse?.initial === initial;
  const searchRowsPending =
    !restricted &&
    (editingQuery ||
      (previousBrowse !== null &&
        sameSelection &&
        previousBrowse.scope.query !== scope.query &&
        ((browse.data.value === undefined && (isLoading || isRefreshing)) ||
          (seekingLetterPage && !error && !isDeferred))));
  const retainedBrowse =
    searchRowsPending && sameSelection ? previousBrowse : null;
  // Six collapsed sources can fit on the first screen. Start just one
  // continuation after showing the head, without delaying initial paint.
  const prefetchNextPage =
    !initial &&
    !scope.source_id &&
    !scope.query &&
    !isDeferred &&
    hasMore &&
    browse.data.items.length === SOURCE_PAGE_SIZE;
  useEffect(() => {
    if (
      focused &&
      !editingQuery &&
      (seekingLetterPage || prefetchNextPage) &&
      !isLoading &&
      !isRefreshing &&
      !isLoadingMore &&
      !error
    )
      loadMore();
  }, [
    focused,
    editingQuery,
    seekingLetterPage,
    prefetchNextPage,
    isLoading,
    isRefreshing,
    isLoadingMore,
    error,
    loadMore,
  ]);

  const onlySource =
    sourceId ??
    (!searchRowsPending &&
    initial &&
    !hasMore &&
    !error &&
    matchingRows.length === 1
      ? matchingRows[0].id
      : undefined);
  // Preview disclosure is derived below. Do not expand intermediate books in
  // the user's current list, or reopen a manually collapsed book on cancel.
  const lastAutoExpansion = useRef<string | null>(null);
  const autoExpansionKey = onlySource
    ? JSON.stringify([checkpoint.identity, onlySource])
    : null;
  const openingSource =
    scrub === null &&
    onlySource &&
    autoExpansionKey !== lastAutoExpansion.current
      ? reviewSourceRowId(onlySource)
      : null;
  useEffect(() => {
    if (scrub !== null) return;
    if (onlySource && autoExpansionKey !== lastAutoExpansion.current)
      expandSource(onlySource);
    lastAutoExpansion.current = autoExpansionKey;
  }, [scrub, onlySource, autoExpansionKey, expandSource]);

  // Pages contain whole sources. Flatten them for virtualized unit cells,
  // scroll anchors and local disclosure.
  const unitItems = useMemo(
    () => matchingRows.flatMap((row) => row.units),
    [matchingRows],
  );
  const units = {
    ...browse,
    data: { ...browse.data, items: unitItems, hasMore },
  };
  const eligibleSource =
    initial && browse.data.eligibleTaskCount !== undefined
      ? matchingRows.find((row) => row.eligible_task_count > 0)?.id
      : undefined;
  const eligible = initial
    ? Boolean(eligibleSource)
    : Boolean(browse.data.eligibleTaskCount);
  const reviewCountPending =
    browse.data.eligibleTaskCount === undefined &&
    !error &&
    availability !== "restricted";
  // Keep the last confirmed appearance through pending counts.
  // This visual snapshot never authorizes a Review action or starts its spinner.
  const reviewAvailable = useRef(true);
  const browseReadOnly = searchRowsPending || scrub !== null;
  // The covered list is inert as a whole; don't restyle every hidden row.
  const listReadOnly = searchRowsPending || listScrubInitial !== null;
  const reviewDisabled = busy || browseReadOnly || !eligible;
  if (units.data.value !== undefined) hasPresentedUnits.current = true;
  const counts = appliedSearch ? matchingInitials : sources.data.initials;
  const catalog = useMemo(
    () =>
      !scope.source_id && !restricted && browse.data.value !== undefined
        ? {
            category: scope.category,
            query: scope.query,
            books: browse.data.items,
            counts,
            hasMore: browse.data.hasMore,
          }
        : null,
    [
      scope,
      restricted,
      browse.data.value,
      browse.data.items,
      browse.data.hasMore,
      counts,
    ],
  );
  // A chooser selection can still scrub the last admitted directory in the
  // same query. Retain whole groups, not a second flattened copy of every unit.
  useLayoutEffect(() => {
    if (catalog)
      lastCatalog.current =
        catalog.books.length <= 24
          ? catalog
          : { ...catalog, books: catalog.books.slice(0, 24), hasMore: true };
    else if (
      restricted ||
      lastCatalog.current?.category !== scope.category ||
      lastCatalog.current.query !== scope.query
    )
      lastCatalog.current = null;
  }, [catalog, restricted, scope.category, scope.query]);
  const seed =
    !restricted &&
    lastCatalog.current?.category === scope.category &&
    lastCatalog.current.query === scope.query
      ? lastCatalog.current
      : null;
  const railCatalog = catalog ?? (value.source ? seed : null);
  const eligibleInitials = useMemo(
    () =>
      new Set(
        railCatalog?.books
          .filter((book) => book.eligible_task_count > 0)
          .map((book) => book.index_initial),
      ),
    [railCatalog],
  );
  const previewEligible = useSyncExternalStore(preview.subscribe, () =>
    eligibleInitials.has(preview.get() ?? ""),
  );
  if (!searchRowsPending && !reviewCountPending)
    reviewAvailable.current =
      nativePreview && railCatalog ? previewEligible : eligible;
  const nextUnits =
    units.data.value === undefined &&
    !units.data.error &&
    units.data.availability !== "restricted" &&
    scope.source_id &&
    seed
      ? (seed.books.find((book) => book.id === scope.source_id)?.units ??
        EMPTY_UNITS)
      : units.data.items;
  const visibleUnits = restricted
    ? EMPTY_UNITS
    : searchRowsPending
      ? (retainedBrowse?.items ?? EMPTY_UNITS)
      : nextUnits;
  const visibleScope = retainedBrowse?.scope ?? scope;
  const visibleHasMore = searchRowsPending ? retainedBrowse?.hasMore : hasMore;
  const footerLoading = !searchRowsPending && isLoadingMore;
  useLayoutEffect(() => {
    lastBrowse.current = restricted
      ? null
      : !searchRowsPending && browse.data.value !== undefined
        ? { scope, initial, items: unitItems, hasMore }
        : retainedBrowse;
  }, [
    restricted,
    searchRowsPending,
    browse.data.value,
    scope,
    initial,
    unitItems,
    hasMore,
    retainedBrowse,
  ]);
  // Keep both presentations open through lift, including a quick tap whose
  // JS preview never committed. The ordinary disclosure effect then takes over.
  const committedExpanded = useMemo(
    () =>
      openingSource && !expanded.includes(openingSource)
        ? [...expanded, openingSource]
        : expanded,
    [openingSource, expanded],
  );
  const visibleExpanded = useMemo(
    () =>
      previewingGroup
        ? onlySource
          ? [reviewSourceRowId(onlySource)]
          : []
        : committedExpanded,
    [previewingGroup, onlySource, committedExpanded],
  );
  const allRows = useMemo(
    () => reviewBrowseRows(visibleUnits, visibleExpanded),
    [visibleUnits, visibleExpanded],
  );
  const previewLimit = !previewingGroup
    ? Infinity
    : scrub && scrub !== "native" && scrub.fillViewport
      ? viewportRows
      : SCRUB_HEAD_ROWS;
  const rows = useMemo(
    () =>
      allRows.length > previewLimit ? allRows.slice(0, previewLimit) : allRows,
    [allRows, previewLimit],
  );
  useEffect(() => {
    if (
      !previewingGroup ||
      !scrub ||
      scrub === "native" ||
      scrub.fillViewport ||
      allRows.length <= SCRUB_HEAD_ROWS
    )
      return;
    // Publish the head before building the rest of this viewport. A late
    // frame for a departed letter (even after A → E → A) cannot fill its list.
    const frame = requestAnimationFrame(() => {
      startTransition(() =>
        setScrub((current) =>
          current === scrub ? { ...scrub, fillViewport: true } : current,
        ),
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [scrub, previewingGroup, allRows.length]);
  rowIds.current = rows.map((item) => item.id);
  const topId = rows[0]?.id;
  const committedLetter =
    !scrub && !searchRowsPending && topId ? (selectedInitial ?? null) : null;
  const [coverHandoff] = useState(() => new ReviewRailCoverHandoff());
  const currentHead = useRef({ topId, committedLetter, viewportHeight });
  // The rail can outlive a remounted category page; publish its initial null too.
  const reported = useRef<string | null | undefined>(undefined);
  const reportPresented = useCallback(() => {
    const { topId, committedLetter, viewportHeight } = currentHead.current;
    const ready =
      committedLetter &&
      topId &&
      visibleCards.current.has(topId) &&
      coverHandoff.canReveal(committedLetter, viewportHeight)
        ? committedLetter
        : null;
    if (reported.current !== ready) {
      reported.current = ready;
      rail.presented.set(ready);
    }
  }, [coverHandoff, rail]);
  useLayoutEffect(
    () => coverHandoff.subscribe(reportPresented),
    [coverHandoff, reportPresented],
  );
  useLayoutEffect(() => {
    currentHead.current = { topId, committedLetter, viewportHeight };
    reportPresented();
  }, [topId, committedLetter, viewportHeight, reportPresented]);
  // The retained picture is pointer-transparent. Acting on the real list never
  // waits for decoding or for a delayed/unavailable network cover.
  const revealOnListTouch = useCallback(() => {
    if (!rail.held.get() && rail.letter.get() !== null) rail.letter.set(null);
  }, [rail]);
  const renderWarmRow = useCallback(
    (row: ReviewBrowseRow, visible: boolean, initial: string) => {
      if (row.kind === "source") {
        const source = sources.data.items.find(
          (s) => s.id === row.unit.source_id,
        );
        return (
          <SourceHeader
            key={row.id}
            unit={row.unit}
            entryCount={row.entryCount}
            source={source}
            expanded={row.expanded}
            active={visible && Boolean(source?.cover_url ?? row.unit.cover_url)}
            coverHandoff={coverHandoff}
            previewInitial={initial}
            disabled
            onExpand={noAction}
          />
        );
      }
      return (
        <UnitRow
          key={row.id}
          unit={row.unit}
          scope={scope}
          density={density}
          expanded={false}
          lastInSource={row.lastInSource}
          active={false}
          disabled
          onExpand={noAction}
          onOpen={noAction}
        />
      );
    },
    [coverHandoff, density, scope, sources.data.items],
  );
  const saveBrowse = useCallback(() => {
    if (!focused || browseReadOnly || restored.current !== checkpoint.identity)
      return;
    void checkpoint
      .save({
        scroll: offset.current,
        sidebar: 0,
        expanded: browseState.current.expanded,
        anchor: anchor.current,
      })
      .catch(() => undefined);
  }, [focused, browseReadOnly, checkpoint.identity, checkpoint.save]);
  const hasUploadHeader = value.category === "podcast";
  const clipUploadPending = Boolean(uploadStatus?.pending);
  const canRetryUpload = clipUploadPending && !uploadStatus?.activeSync;
  const initialError = Boolean(error && units.data.value === undefined);
  const emptyWithFailure =
    rows.length === 0 &&
    (restricted ||
      (!searchRowsPending &&
        (initialError ||
          Boolean(paginationError) ||
          (hasUploadHeader && Boolean(error)))));
  const retryList = () => {
    void units.actions.refresh().catch(() => undefined);
    if (initialError && sources.data.error) {
      void sources.actions.refresh().catch(() => undefined);
    }
  };
  // Keep a confirmed empty result visible during background refresh.
  // A confirmed empty letter does not need the remaining category pages.
  const confirmedEmpty =
    query === value.query &&
    rows.length === 0 &&
    (units.data.coverage === "complete" ||
      (initial && matchingInitials?.[initial] === 0)) &&
    !isLoading &&
    !emptyWithFailure &&
    !hasMore;
  const hasFilters = Boolean(query.trim() || value.source || value.initial);
  // FlatList counts the upload status header before all source rows.
  const stickySourceHeaders = useMemo(
    () =>
      rows.flatMap((row, index) =>
        row.kind === "source" ? [index + (hasUploadHeader ? 1 : 0)] : [],
      ),
    [rows, hasUploadHeader],
  );
  useEffect(() => {
    if (
      browseReadOnly ||
      !checkpoint.loaded ||
      restored.current === checkpoint.identity
    )
      return;
    const saved = checkpoint.value;
    if (!saved || restoreIdentity.current !== checkpoint.identity) {
      restoreIdentity.current = null;
      restored.current = checkpoint.identity;
      return;
    }
    if (
      saved.anchor &&
      !units.data.items.some(
        (item) =>
          item.id === saved.anchor ||
          reviewSourceRowId(item.source_id) === saved.anchor,
      ) &&
      units.data.hasMore
    ) {
      units.actions.loadMore();
      return;
    }
    if (units.data.isLoading || units.data.isRefreshing) return;
    // An anchored chapter or episode must be visible inside its source.
    const restoredExpanded = new Set(saved.expanded);
    const anchoredUnit = units.data.items.find(
      (unit) => unit.id === saved.anchor,
    );
    if (anchoredUnit)
      restoredExpanded.add(reviewSourceRowId(anchoredUnit.source_id));
    setExpanded([...restoredExpanded]);
    offset.current = saved.scroll;
    const frame = requestAnimationFrame(() => {
      // A user drag takes precedence over a pending asynchronous restoration.
      if (restoreIdentity.current !== checkpoint.identity) return;
      list.current?.scrollToOffset({ offset: saved.scroll, animated: false });
      restoreIdentity.current = null;
      restored.current = checkpoint.identity;
    });
    return () => cancelAnimationFrame(frame);
  }, [
    checkpoint.loaded,
    checkpoint.identity,
    checkpoint.value,
    browseReadOnly,
    units.data.items,
    units.data.hasMore,
    units.data.isLoading,
    units.data.isRefreshing,
    units.actions.loadMore,
  ]);
  const canOpenSourceChooser =
    Boolean(value.source || initial) || (sources.data.totalCount ?? 0) > 0;
  const activity = useMemo(
    () => ({
      contribution: {
        id: "mobile:review-hub",
        platform: "mobile" as const,
        domain: "review",
        activity: "choosing_review",
        priority: 40,
        updatedAt: new Date().toISOString(),
        title: t("learning:reviewHub.activityTitle"),
        state: {
          type: "generic" as const,
          kind: "browse",
          data: { category: value.category, loading: units.data.isLoading },
        },
      },
      role: "primary" as const,
      attention: "focused" as const,
      signature: `${value.category}:${units.data.isLoading}`,
    }),
    [value.category, units.data.isLoading, t],
  );
  useFocusedActivitySource(
    `mobile:review-hub:${category}`,
    focused ? activity : null,
  );
  useEffect(() => {
    if (query === value.query) return;
    const timer = setTimeout(
      () => setValue((previous) => ({ ...previous, query })),
      180,
    );
    return () => clearTimeout(timer);
  }, [query, value.query]);
  const choose = useCallback(
    (
      source?: string,
      title?: string,
      materialStatus?: ReviewWorkspaceSource["material_status"],
    ) => {
      hasPresentedUnits.current = true;
      setChosenSource(
        source && title
          ? { id: source, title, material_status: materialStatus }
          : null,
      );
      setValue((previous) => ({
        ...previous,
        source,
        initial: undefined,
        view: "chapters",
      }));
      if (source) expandSource(source);
      list.current?.scrollToOffset({ offset: 0, animated: false });
    },
    [expandSource],
  );
  const chooseInitial = useCallback((initial: string) => {
    beforeScrubOffset.current = null;
    list.current?.scrollToOffset({ offset: 0, animated: false });
    const current = browseState.current.value;
    if (current.initial === initial && !current.source) return;
    setChosenSource(null);
    setExpanded([]);
    setValue((previous) => ({
      ...previous,
      source: undefined,
      initial,
      view: "chapters",
    }));
  }, []);
  const onExpand = useCallback((id: string) => {
    retainedDensityAnchor.current = null;
    densityAnchor.current = null;
    setExpanded((ids) =>
      ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id],
    );
  }, []);
  const onSourceExpand = useCallback(
    (id: string) => {
      const collapsing = browseState.current.expanded.includes(id);
      if (!collapsing) {
        expandedSourcePositions.current.set(id, {
          offset: offset.current,
          scope: checkpoint.identity,
        });
        onExpand(id);
        return;
      }
      const openedAt = expandedSourcePositions.current.get(id);
      expandedSourcePositions.current.delete(id);
      // Viewability can omit a partly clipped header. A local roundtrip must
      // still leave its offset and mounted cover alone if the user hasn't moved.
      const unchangedPosition =
        openedAt?.scope === checkpoint.identity &&
        Math.abs(offset.current - openedAt.offset) < 1;
      const index = rowIds.current.indexOf(id);
      const firstVisible = rowIds.current.indexOf(anchor.current ?? "");
      if (
        !unchangedPosition &&
        offset.current > 0 &&
        index >= 0 &&
        firstVisible > index
      ) {
        // Resolve the measured offset with the CURRENT cell key. Mutating a
        // ref-backed key first makes FlatList fall back to estimated geometry.
        anchor.current = id;
        list.current?.scrollToIndex({
          index,
          viewPosition: 0,
          animated: false,
        });
        // Reset only the scrolled Fabric sticky wrapper after positioning it.
        setStickyHeaderResets((previous) => {
          const next = new Map(previous);
          next.set(id, (previous.get(id) ?? 0) + 1);
          return next;
        });
      }
      onExpand(id);
    },
    [checkpoint.identity, onExpand],
  );
  const open = useCallback(
    (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => {
      if (
        searchRowsPending ||
        unit.material_status === "unresolved" ||
        entry?.material_status === "unresolved"
      )
        return;
      const location = browseState.current.value;
      saveBrowse();
      dismissSearch();
      if (location.category === "podcast") {
        const clipId = getPodcastReviewClipId(entry?.task);
        if (entry && clipId === null) return;
        router.push(
          mobileRoutes.podcastEpisodeReview(unit.episode_id!, {
            clip: clipId ?? undefined,
            query: location.query,
            returnTo: reviewReturnHref(location),
          }) as never,
        );
      } else
        router.push(
          mobileRoutes.readingChapter(
            unit.id,
            reviewChapterParams(
              {
                category: location.category,
                source_id: location.source,
                query: location.query,
                unit_id: unit.id,
              },
              unit.id,
              entry?.task,
              entry?.id,
              reviewReturnHref(location),
            ),
          ) as never,
        );
    },
    [router, saveBrowse, dismissSearch, searchRowsPending],
  );
  const review = async () => {
    if (reviewDisabled) return;
    dismissSearch();
    setBusy(true);
    const current = authService.captureLocalAdmissionGuard();
    const generation = focusGeneration.current;
    const isCurrent = () => current() && generation === focusGeneration.current;
    // Start in the first eligible source for the selected letter. The return
    // route still points to the whole letter group.
    const reviewScope = eligibleSource
      ? { ...scope, source_id: eligibleSource }
      : scope;
    try {
      const task = await resolveReviewWorkspaceTask(cache, reviewScope);
      if (!isCurrent() || !task) return;
      const latest = browseState.current.value;
      if (
        latest.category !== value.category ||
        latest.query !== value.query ||
        latest.source !== value.source ||
        latest.initial !== value.initial
      )
        return;
      saveBrowse();
      if (task.kind === "podcast_clip") {
        const clipId = getPodcastReviewClipId(task);
        if (clipId === null) throw new Error("invalid_podcast_review_task");
        router.push(
          mobileRoutes.podcastEpisodeReview(
            Number(task.unit_id.replace("episode:", "")),
            reviewPodcastParams(Number(task.unit_id.slice(8)), {
              clipId,
              query: value.query,
              scope: reviewScope,
              returnTo: reviewReturnHref(value),
            }),
          ) as never,
        );
      } else
        router.push(
          mobileRoutes.readingChapter(
            task.unit_id,
            reviewChapterParams(
              reviewScope,
              task.unit_id,
              task,
              undefined,
              reviewReturnHref(value),
            ),
          ) as never,
        );
    } catch (error) {
      if (!isCurrent()) return;
      reportMobileActionFailure(error, { operation: "review.workspace.start" });
      showNativeNotice({
        message: describeMessage("learning:reviewHub.unavailableNotice"),
        tone: "warning",
      });
    } finally {
      if (current()) setBusy(false);
    }
  };
  const clearSearch = () => {
    setQuery("");
    setValue((previous) => ({ ...previous, query: "" }));
    list.current?.scrollToOffset({ offset: 0, animated: false });
  };
  const startLabel = t(
    category === "podcast"
      ? "podcast:review.activity.start"
      : "learning:reviewWorkspace.review",
  );
  const EmptyCategoryIcon = category === "podcast" ? Headphones : BookOpen;

  return (
    <>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: 12,
          rowGap: 8,
          marginHorizontal: 16,
          marginVertical: 8,
          minHeight: 44,
        }}
      >
        {showSearchField ? (
          <View
            style={{
              flex: 1,
              // Let the actions wrap instead of squeezing out the search term.
              minWidth: 132,
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: colors.surface.raised,
              borderColor: colors.border.default,
              borderWidth: StyleSheet.hairlineWidth,
              borderRadius: 8,
            }}
          >
            <TextInput
              accessibilityLabel={t("learning:reviewWorkspace.search")}
              autoFocus={searching}
              value={query}
              onChangeText={setQuery}
              onFocus={() => setSearching(true)}
              onBlur={() => setSearching(false)}
              onSubmitEditing={dismissSearch}
              returnKeyType="search"
              placeholder={t("learning:reviewWorkspace.search")}
              placeholderTextColor={colors.text.muted}
              underlineColorAndroid="transparent"
              maxLength={200}
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 44,
                paddingStart: 32,
                paddingEnd: hasSearchTerm ? 0 : 10,
                paddingVertical: 0,
                fontSize: 13,
                color: colors.text.primary,
              }}
            />
            <View
              pointerEvents="none"
              style={{ position: "absolute", start: 9 }}
            >
              <Search size={16} color={colors.text.secondary} />
            </View>
            {hasSearchTerm ? (
              <StyledPressable
                accessible
                accessibilityRole="button"
                accessibilityLabel={t(
                  "sources:library.actions.clearSearchTitle",
                )}
                onPress={clearSearch}
                style={({ pressed }) => ({
                  width: 44,
                  height: 44,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 8,
                  backgroundColor: pressed
                    ? colors.surface.raisedHover
                    : undefined,
                })}
              >
                <X size={16} color={colors.text.secondary} />
              </StyledPressable>
            ) : null}
          </View>
        ) : (
          <>
            <Pressable
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t("learning:reviewWorkspace.search")}
              onPress={() => setSearching(true)}
              style={{
                width: 28,
                height: 32,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Search size={17} color={colors.text.secondary} />
            </Pressable>
            <View style={{ flex: 1 }} />
          </>
        )}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            marginStart: "auto",
          }}
        >
          {!searching && !emptyWithFailure ? (
            <View
              style={{
                flexDirection: "row",
                height: 32,
                padding: 2,
                borderRadius: 8,
                borderWidth: 0.5,
                borderColor: colors.border.default,
                backgroundColor: colors.surface.raised,
              }}
            >
              {(["compact", "context"] as const).map((density) => {
                const selected = value.density === density;
                const Icon = density === "context" ? LayoutList : List;
                return (
                  <StyledPressable
                    key={density}
                    hitSlop={{ top: 9, bottom: 9 }}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      `learning:reviewWorkspace.${density}`,
                    )}
                    accessibilityState={{ selected }}
                    onPress={() => changeDensity(density)}
                    style={({ pressed }) => ({
                      width: 44,
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: 5,
                      backgroundColor:
                        selected || pressed
                          ? rgbaToken(colors.text.primary, 0.09)
                          : "transparent",
                    })}
                  >
                    <Icon
                      size={18}
                      strokeWidth={selected ? 2 : 1.75}
                      color={selected ? colors.text.primary : colors.text.muted}
                    />
                  </StyledPressable>
                );
              })}
            </View>
          ) : null}
          <Pressable
            accessible
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={startLabel}
            accessibilityState={{ disabled: reviewDisabled, busy }}
            disabled={reviewDisabled}
            onPress={() => void review()}
            style={{
              height: 32,
              borderRadius: 8,
              paddingHorizontal: 18,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.action.primaryBg,
              opacity: reviewAvailable.current ? 1 : 0.4,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: "600",
                color: colors.text.inverse,
                opacity: busy ? 0 : 1,
              }}
            >
              {startLabel}
            </Text>
            {busy ? (
              <ActivityIndicator
                color={colors.text.inverse}
                size="small"
                style={{ position: "absolute" }}
              />
            ) : null}
          </Pressable>
        </View>
      </View>
      <View style={{ flex: 1 }} onTouchStart={dismissSearch}>
        <View
          ref={viewport}
          testID="review-browse-viewport"
          collapsable={false}
          onTouchStart={revealOnListTouch}
          pointerEvents={nativePreview ? "none" : "auto"}
          accessibilityElementsHidden={nativePreview}
          importantForAccessibility={
            nativePreview ? "no-hide-descendants" : "auto"
          }
          onLayout={({ nativeEvent: { layout } }) =>
            setViewportHeight(layout.height)
          }
          style={{ flex: 1, paddingLeft: 40, paddingRight: 16 }}
        >
          <GestureDetector gesture={listGesture}>
            <FlatList
              ref={list}
              showsVerticalScrollIndicator={false}
              data={rows}
              stickyHeaderIndices={stickySourceHeaders}
              // Keep clipping off even while a source switch temporarily has no
              // headers; toggling it can invalidate Fabric's child indices.
              removeClippedSubviews={false}
              onContentSizeChange={scheduleDensityAlignment}
              onScrollToIndexFailed={({ index, averageItemLength }) => {
                const pending = retainedDensityAnchor.current;
                if (
                  !pending ||
                  pending.scope !== checkpoint.identity ||
                  pending.index !== index
                )
                  return;
                densityAnchor.current = pending;
                list.current?.scrollToOffset({
                  offset: Math.max(0, index * averageItemLength),
                  animated: false,
                });
              }}
              viewabilityConfig={viewability.current}
              onViewableItemsChanged={onViewableItemsChanged}
              onScroll={(event) => {
                offset.current = event.nativeEvent.contentOffset.y;
              }}
              scrollEventThrottle={100}
              onMomentumScrollEnd={saveBrowse}
              keyExtractor={(item) =>
                item.kind === "source"
                  ? `${item.id}:${stickyHeaderResets.get(item.id) ?? 0}`
                  : item.id
              }
              renderItem={({ item }) => (
                <View
                  collapsable={false}
                  ref={(node) => {
                    if (node) visibleCards.current.set(item.id, node);
                    else visibleCards.current.delete(item.id);
                  }}
                  onLayout={() => {
                    if (item.id === currentHead.current.topId)
                      reportPresented();
                    scheduleDensityAlignment();
                  }}
                >
                  {item.kind === "source" ? (
                    <SourceHeader
                      unit={item.unit}
                      entryCount={item.entryCount}
                      source={
                        sources.data.items.find(
                          (source) => source.id === item.unit.source_id,
                        ) ??
                        (chosenSource?.id === item.unit.source_id
                          ? chosenSource
                          : undefined)
                      }
                      expanded={item.expanded}
                      active={focused}
                      coverHandoff={coverHandoff}
                      disabled={listReadOnly}
                      onExpand={onSourceExpand}
                    />
                  ) : (
                    <UnitRow
                      unit={item.unit}
                      scope={visibleScope}
                      density={value.density}
                      expanded={visibleExpanded.includes(item.id)}
                      lastInSource={item.lastInSource}
                      active={focused}
                      disabled={listReadOnly}
                      onExpand={onExpand}
                      onOpen={open}
                    />
                  )}
                </View>
              )}
              initialNumToRender={BROWSE_BATCH_SIZE}
              // Don't overscan a freshly picked letter until the user scrolls.
              windowSize={
                initial &&
                (scrub !== null || paginationScope !== checkpoint.identity)
                  ? 1
                  : 7
              }
              maxToRenderPerBatch={BROWSE_BATCH_SIZE}
              keyboardShouldPersistTaps="handled"
              onScrollBeginDrag={() => {
                if (!searchRowsPending) setPaginationScope(checkpoint.identity);
                restoreIdentity.current = null;
                restored.current = checkpoint.identity;
                retainedDensityAnchor.current = null;
                densityAnchor.current = null;
                dismissSearch();
              }}
              onEndReached={
                !browseReadOnly &&
                units.data.hasMore &&
                !isLoadingMore &&
                !error &&
                paginationScope === checkpoint.identity
                  ? loadMore
                  : undefined
              }
              onEndReachedThreshold={0.6}
              contentContainerStyle={{
                paddingBottom: 110,
                flexGrow: canRetryUpload && rows.length === 0 ? 1 : undefined,
              }}
              ListHeaderComponent={
                hasUploadHeader ? (
                  <ReviewPodcastUploadStatus
                    status={rows.length > 0 ? uploadStatus : null}
                  />
                ) : null
              }
              ListEmptyComponent={
                canRetryUpload ? (
                  <View style={{ flex: 1, justifyContent: "center" }}>
                    <ReviewPodcastUploadStatus status={uploadStatus} />
                  </View>
                ) : clipUploadPending ||
                  (!initial &&
                    isLoading &&
                    hasPresentedUnits.current) ? null : browse.data
                    .isRefreshingClip ||
                  isLoading ||
                  (!focused && availability === "missing") ||
                  (seekingLetterPage && isRefreshing && !emptyWithFailure) ? (
                  <ReviewHubLoadingState />
                ) : emptyWithFailure ? (
                  <ReadFailureRow
                    message={t(
                      restricted
                        ? "learning:reviewHub.accessRestricted"
                        : "learning:reviewHub.listLoadFailed",
                    )}
                    onRetry={error ? retryList : undefined}
                    retryAccessibilityLabel={t("learning:reviewHub.reloadList")}
                    retrying={isRefreshing}
                  />
                ) : confirmedEmpty ? (
                  <View
                    testID="review-empty-state"
                    style={{
                      alignItems: "center",
                      backgroundColor: colors.surface.raised,
                      borderRadius: 12,
                      flexDirection: "row",
                      gap: 10,
                      minHeight: 56,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                    }}
                  >
                    <EmptyCategoryIcon
                      size={17}
                      color={colors.text.secondary}
                    />
                    <Text
                      style={{
                        flex: 1,
                        color: colors.text.secondary,
                        fontSize: 13,
                        lineHeight: 19,
                      }}
                    >
                      {t(
                        hasFilters
                          ? "learning:reviewWorkspace.empty"
                          : category === "podcast"
                            ? "learning:reviewWorkspace.emptyPodcast"
                            : "learning:reviewWorkspace.emptyReading",
                      )}
                    </Text>
                  </View>
                ) : null
              }
              ListFooterComponent={
                rows !== allRows ||
                (isLoading && !retainedBrowse) ||
                emptyWithFailure ||
                restricted ? null : paginationError && !searchRowsPending ? (
                  <ReadFailureRow
                    variant="footer"
                    message={t("learning:reviewHub.moreLoadFailed")}
                    onRetry={retryList}
                    retryAccessibilityLabel={t(
                      "learning:reviewHub.loadMoreAfterFailure",
                    )}
                    retrying={isRefreshing}
                  />
                ) : visibleHasMore ? (
                  <Pressable
                    accessible
                    accessibilityRole="button"
                    accessibilityLabel={t("learning:reviewWorkspace.loadMore")}
                    accessibilityState={{ busy: footerLoading }}
                    disabled={browseReadOnly || isLoadingMore || isRefreshing}
                    onPress={() => {
                      setPaginationScope(checkpoint.identity);
                      loadMore();
                    }}
                    style={{ padding: 16, alignItems: "center" }}
                  >
                    <Text
                      style={{
                        color: colors.text.secondary,
                        opacity: footerLoading ? 0 : 1,
                      }}
                    >
                      {t("learning:reviewWorkspace.loadMore")}
                    </Text>
                    {footerLoading ? (
                      <ActivityIndicator
                        color={colors.text.muted}
                        style={StyleSheet.absoluteFill}
                      />
                    ) : null}
                  </Pressable>
                ) : null
              }
            />
          </GestureDetector>
        </View>
        {focused &&
          !chooser &&
          !canRetryUpload &&
          !searchRowsPending &&
          !restricted &&
          !error &&
          viewportHeight > 0 &&
          railCatalog &&
          railCatalog.books.length > 0 && (
            <ReviewRailViewport
              books={railCatalog.books}
              counts={railCatalog.counts}
              hasMore={railCatalog.hasMore}
              height={viewportHeight}
              rowLimit={viewportRows}
              selectedInitial={selectedInitial}
              expanded={committedExpanded}
              rail={rail}
              onPrepared={onPrepared}
              preview={preview}
              active={nativePreview}
              canvas={colors.surface.canvas}
              renderRow={renderWarmRow}
            />
          )}
        <ReviewSourceIndex
          category={category}
          active={focused}
          rail={rail}
          preview={preview}
          initials={sources.data.initials}
          directory={sources.data.value?.items}
          matchingInitials={visibleSearchInitials}
          // An admitted scrub can switch away from a specific source. While
          // that read loads, keep its confirmed search letters usable.
          searchPending={
            restricted ||
            searchRowsPending ||
            (searchRailPending && scrub === null)
          }
          selected={value.source}
          selectedInitial={selectedInitial}
          chooser={focused && chooser}
          onOpenChooser={canOpenSourceChooser ? openChooser : undefined}
          onCloseChooser={closeChooser}
          onChoose={choose}
          onPreviewInitial={previewInitial}
          onChooseInitial={chooseInitial}
        />
      </View>
    </>
  );
});
