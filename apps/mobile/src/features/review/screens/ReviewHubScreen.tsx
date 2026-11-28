import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
import Animated, {
  measure,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import {
  authService,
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
import {
  reviewSourceRowId,
  reviewBrowseRows,
  type ReviewBrowseRow,
} from "../reviewBrowseRows";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { rgbaToken } from "../../../styles/tokens";

const SOURCE_PAGE_SIZE = 6;
const EMPTY_UNITS: ReviewWorkspaceUnit[] = [];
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
  onExpand,
}: {
  unit: ReviewWorkspaceUnit;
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
  const coverUrl = source?.cover_url ?? unit.cover_url;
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
        {coverUrl ? (
          <CachedCoverImage
            source={{ uri: resolveSourceCoverUrl(coverUrl) }}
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
              minHeight: 52,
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
  const [query, setQuery] = useState(value.query);
  const hasSearchTerm = query.length > 0;
  const showSearchField = searching || hasSearchTerm;
  const [chooser, setChooser] = useState(false);
  const [chosenSource, setChosenSource] = useState<{
    id: string;
    title: string;
    material_status?: ReviewWorkspaceSource["material_status"];
  } | null>(null);
  const [preview, setPreview] = useState(false);
  const [previewSource, setPreviewSource] = useState<string | null>(null);
  const [preparedSource, setPreparedSource] = useState<string | null>(null);
  const hasPresentedUnits = useRef(false);
  const renderedRows = useRef<ReviewWorkspaceUnit[]>([]);
  const previewRows = useRef<ReviewWorkspaceUnit[]>([]);
  const unfilteredUnits = useRef<{
    category: ReviewBrowseLocation["category"];
    query: string;
    items: ReviewWorkspaceUnit[];
  } | null>(null);
  const contentOpacity = useSharedValue(1);
  const contentStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
  }));
  useEffect(() => {
    contentOpacity.value = withTiming(preview ? 0.35 : 1, {
      duration: 120,
      reduceMotion: ReduceMotion.System,
    });
  }, [preview, contentOpacity]);
  useEffect(() => {
    setPreparedSource(null);
    if (!preview || !previewSource) return;
    // Prepare the highlighted source after a short dwell so a fast scrub
    // leaves the list and its reads undisturbed.
    const timer = setTimeout(() => setPreparedSource(previewSource), 120);
    return () => clearTimeout(timer);
  }, [preview, previewSource]);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    if (focused) swipeBlocked.set(preview || chooser || busy);
  }, [busy, chooser, focused, preview, swipeBlocked]);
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
  const checkpoint = useReviewBrowseCheckpoint(cache, value);
  // Only an explicit chapter/session return restores a saved list position.
  // A fresh tab visit must not fetch extra pages to reach an old scroll anchor.
  const restoreIdentity = useRef(entry?.restore ? checkpoint.identity : null);
  const restored = useRef<string | null>(null);
  const [paginationScope, setPaginationScope] = useState<string | null>(null);
  useEffect(() => setPaginationScope(null), [checkpoint.identity]);
  const setSourcePreview = useCallback(
    (active: boolean) => {
      if (active) {
        previewRows.current = renderedRows.current;
        restoreIdentity.current = null;
        restored.current = checkpoint.identity;
        setPaginationScope(null);
      } else {
        setPreviewSource(null);
      }
      setPreview(active);
    },
    [checkpoint.identity],
  );
  const offset = useRef(0);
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
      source_id: value.source,
      query: value.query,
    }),
    [value.category, value.source, value.query],
  );
  const sources = useReviewBrowseReadModel({
    cache,
    view: "sources",
    scope: { category: value.category },
    // A bounded directory makes complete letter buckets immediately usable;
    // larger directories still use the chooser's normal paginated queries.
    pageSize: 32,
    active: focused,
  });
  const unitScope = useMemo(
    () => ({
      ...scope,
      source_id: preview && previewSource ? previewSource : scope.source_id,
    }),
    [scope, preview, previewSource],
  );
  const prepareUnits =
    !preview || (previewSource !== null && preparedSource === previewSource);
  const browse = useReviewBrowseReadModel({
    cache,
    view: "books",
    scope: unitScope,
    enabled: prepareUnits,
    active: focused && prepareUnits,
    pageSize: SOURCE_PAGE_SIZE,
  });
  const initial = value.source ? undefined : value.initial;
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
      !preview &&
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
    preview,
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
    value.source ??
    (!preview &&
    !searchRowsPending &&
    initial &&
    !hasMore &&
    !error &&
    matchingRows.length === 1
      ? matchingRows[0].id
      : undefined);
  useEffect(() => {
    if (onlySource) expandSource(onlySource);
  }, [onlySource, expandSource]);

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
    initial && !preview && browse.data.eligibleTaskCount !== undefined
      ? matchingRows.find((row) => row.eligible_task_count > 0)?.id
      : undefined;
  const eligible = initial
    ? Boolean(eligibleSource)
    : Boolean(browse.data.eligibleTaskCount);
  const reviewCountPending =
    browse.data.eligibleTaskCount === undefined &&
    !error &&
    availability !== "restricted";
  // Keep the last confirmed appearance through previews and pending counts.
  // This visual snapshot never authorizes a Review action or starts its spinner.
  const reviewAvailable = useRef(true);
  if (!preview && !searchRowsPending && !reviewCountPending)
    reviewAvailable.current = eligible;
  const reviewDisabled = busy || preview || searchRowsPending || !eligible;
  if (units.data.value !== undefined) hasPresentedUnits.current = true;
  if (!unitScope.source_id && units.data.value !== undefined) {
    // Seed source selection from admitted groups in the same category and
    // query. Bound the groups before flattening to retain their whole lists.
    unfilteredUnits.current = {
      category: unitScope.category,
      query: unitScope.query,
      items: browse.data.items.slice(0, 24).flatMap((row) => row.units),
    };
  }
  const seed = unfilteredUnits.current;
  const nextUnits =
    units.data.value === undefined &&
    !units.data.error &&
    units.data.availability !== "restricted" &&
    unitScope.source_id &&
    seed?.category === unitScope.category &&
    seed.query === unitScope.query
      ? seed.items.filter((item) => item.source_id === unitScope.source_id)
      : units.data.items;
  // Scrubbing owns its dimmed background independently of text search.
  const visibleUnits = restricted
    ? EMPTY_UNITS
    : preview
      ? previewRows.current
      : searchRowsPending
        ? (retainedBrowse?.items ?? EMPTY_UNITS)
        : nextUnits;
  const visibleScope = retainedBrowse?.scope ?? scope;
  const visibleHasMore = searchRowsPending ? retainedBrowse?.hasMore : hasMore;
  const footerLoading = !searchRowsPending && isLoadingMore;
  useLayoutEffect(() => {
    if (restricted) lastBrowse.current = null;
    else if (!preview)
      lastBrowse.current =
        !searchRowsPending && browse.data.value !== undefined
          ? { scope, initial, items: unitItems, hasMore }
          : retainedBrowse;
  }, [
    restricted,
    preview,
    searchRowsPending,
    browse.data.value,
    scope,
    initial,
    unitItems,
    hasMore,
    retainedBrowse,
  ]);
  renderedRows.current = visibleUnits;
  const rows = useMemo(
    () => reviewBrowseRows(visibleUnits, expanded),
    [visibleUnits, expanded],
  );
  rowIds.current = rows.map((item) => item.id);
  const saveBrowse = useCallback(() => {
    if (
      !focused ||
      preview ||
      searchRowsPending ||
      restored.current !== checkpoint.identity
    )
      return;
    void checkpoint
      .save({
        scroll: offset.current,
        sidebar: 0,
        expanded: browseState.current.expanded,
        anchor: anchor.current,
      })
      .catch(() => undefined);
  }, [
    focused,
    preview,
    searchRowsPending,
    checkpoint.identity,
    checkpoint.save,
  ]);
  const hasUploadHeader = value.category === "podcast";
  const uploadStatus = usePodcastClipUploadStatus(hasUploadHeader);
  const clipUploadPending = Boolean(uploadStatus?.pending);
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
      searchRowsPending ||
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
    searchRowsPending,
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
        <Animated.View
          ref={viewport}
          collapsable={false}
          pointerEvents={preview ? "none" : "auto"}
          importantForAccessibility={preview ? "no-hide-descendants" : "auto"}
          style={[
            {
              flex: 1,
              paddingLeft: 40,
              paddingRight: 16,
            },
            contentStyle,
          ]}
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
                  onLayout={scheduleDensityAlignment}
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
                      disabled={searchRowsPending}
                      onExpand={onSourceExpand}
                    />
                  ) : (
                    <UnitRow
                      unit={item.unit}
                      scope={visibleScope}
                      density={value.density}
                      expanded={expanded.includes(item.id)}
                      lastInSource={item.lastInSource}
                      active={focused}
                      disabled={searchRowsPending}
                      onExpand={onExpand}
                      onOpen={open}
                    />
                  )}
                </View>
              )}
              initialNumToRender={6}
              windowSize={7}
              maxToRenderPerBatch={6}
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
                !preview &&
                !searchRowsPending &&
                units.data.hasMore &&
                !isLoadingMore &&
                !error &&
                paginationScope === checkpoint.identity
                  ? loadMore
                  : undefined
              }
              onEndReachedThreshold={0.6}
              contentContainerStyle={{ paddingBottom: 110 }}
              ListHeaderComponent={
                hasUploadHeader ? (
                  <ReviewPodcastUploadStatus status={uploadStatus} />
                ) : null
              }
              ListEmptyComponent={
                preview ||
                clipUploadPending ||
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
                preview ||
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
                    disabled={
                      searchRowsPending || isLoadingMore || isRefreshing
                    }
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
        </Animated.View>
        <ReviewSourceIndex
          category={category}
          active={focused}
          rail={rail}
          initials={sources.data.initials}
          matchingInitials={visibleSearchInitials}
          searchPending={searchRailPending || searchRowsPending}
          directory={sources.data.items}
          selected={value.source}
          selectedInitial={initial}
          chooser={focused && chooser}
          onOpenChooser={canOpenSourceChooser ? openChooser : undefined}
          onCloseChooser={closeChooser}
          onChoose={choose}
          onChooseInitial={chooseInitial}
          onPreview={setSourcePreview}
          onHighlight={setPreviewSource}
        />
      </View>
    </>
  );
});
