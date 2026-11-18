import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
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
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import {
  BookOpen,
  Headphones,
  Search,
  LayoutList,
  List,
  ChevronDown,
  ChevronRight,
} from "lucide-react-native";
import { FocusedScreenContent } from "../../../navigation/FocusedScreenContent";
import { ReviewPodcastUploadStatus } from "../ReviewPodcastUploadStatus";
import { useFocusedActivitySource } from "../../../currentActivity/useFocusedActivitySource";
import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import { mobileRoutes } from "../../../navigation/routes";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { resolveSourceCoverUrl } from "../../sources/sourceCoverUrl";
import { ReviewSourceIndex } from "../ReviewSourceIndex";
import {
  reviewBookRowId,
  reviewBrowseRows,
  type ReviewBrowseRow,
} from "../reviewBrowseRows";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { rgbaToken } from "../../../styles/tokens";

const BOOK_PAGE_SIZE = 6;

export function ReviewHubLoadingState() {
  const { colors } = useMobileTheme();
  return (
    <ActivityIndicator style={{ margin: 32 }} color={colors.text.primary} />
  );
}
export function ReviewHubFeedbackNotice({
  message,
  onRetry,
}: {
  message: MessageDescriptor;
  tone: "error" | "warning";
  onRetry: () => void;
}) {
  const { t, formatMessage } = useI18n();
  const { colors } = useMobileTheme();
  return (
    <View style={{ padding: 16 }}>
      <Text accessibilityRole="alert" style={{ color: colors.text.secondary }}>
        {formatMessage(message)}
      </Text>
      <Pressable onPress={onRetry} style={{ paddingVertical: 12 }}>
        <Text style={{ color: colors.action.primaryBg }}>
          {t("common:actions.retry")}
        </Text>
      </Pressable>
    </View>
  );
}
const BookHeader = memo(function BookHeader({
  unit,
  source,
  entryCount,
  expanded,
  onExpand,
}: {
  unit: ReviewWorkspaceUnit;
  source?: Partial<
    Pick<ReviewWorkspaceSource, "material_status" | "cover_url">
  >;
  entryCount: number;
  expanded: boolean;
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
  return (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ expanded }}
      accessibilityValue={{
        text: t("learning:reviewWorkspace.entries", { count: entryCount }),
      }}
      onPress={() => onExpand(reviewBookRowId(unit.source_id))}
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 96,
        gap: 8,
        paddingHorizontal: 6,
        paddingVertical: 8,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.border.subtle,
        // Chapters scroll behind the native sticky header.
        backgroundColor: colors.surface.canvas,
      }}
    >
      <View
        style={{
          width: 56,
          height: 80,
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
          <BookOpen size={22} color={colors.text.muted} />
        )}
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
      </View>
      <Text
        numberOfLines={4}
        ellipsizeMode="tail"
        style={{
          flex: 1,
          color: colors.text.primary,
          fontSize: 14,
          lineHeight: 20,
          fontWeight: "600",
        }}
      >
        {title}
      </Text>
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
  sourceMaterialStatus,
  scope,
  density,
  expanded,
  grouped,
  lastInBook,
  onExpand,
  onOpen,
  onSource,
}: {
  unit: ReviewWorkspaceUnit;
  sourceMaterialStatus?: ReviewWorkspaceSource["material_status"];
  scope: ReviewWorkspaceScope;
  density: string;
  expanded: boolean;
  grouped: boolean;
  lastInBook: boolean;
  onExpand: (id: string) => void;
  onOpen: (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => void;
  onSource: (id: string) => void;
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const unresolved = unit.material_status === "unresolved";
  // The paginated directory may not have loaded the neutral Source yet.
  const unresolvedSource =
    sourceMaterialStatus === "unresolved" ||
    (sourceMaterialStatus === undefined &&
      unit.source_id === "historical:reading");
  const title = unresolved
    ? t("learning:reviewWorkspace.unresolvedTitle")
    : unit.title;
  return (
    <View
      style={{
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.border.subtle,
        backgroundColor: rgbaToken(colors.surface.canvasRgb, 0.4),
        marginBottom: grouped && lastInBook ? 12 : 0,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingStart: grouped ? 16 : 6,
          paddingEnd: 4,
          paddingVertical: grouped ? 0 : 8,
          gap: 10,
        }}
      >
        {!grouped && unit.cover_url ? (
          <CachedCoverImage
            source={{ uri: resolveSourceCoverUrl(unit.cover_url) }}
            contentFit="cover"
            style={{
              width: 56,
              height: 56,
              borderRadius: 8,
            }}
          />
        ) : null}
        <View style={{ flex: 1 }}>
          <Pressable
            onPress={() => (unresolved ? onExpand(unit.id) : onOpen(unit))}
            accessibilityRole="button"
            accessibilityState={unresolved ? { expanded } : undefined}
            style={{
              minHeight: grouped ? 52 : 32,
              justifyContent: "center",
              paddingVertical: grouped ? 14 : 4,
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
          {!grouped ? (
            <Pressable onPress={() => onSource(unit.source_id)} hitSlop={6}>
              <Text
                style={{
                  color: colors.text.muted,
                  fontSize: 12,
                  lineHeight: 16,
                }}
                numberOfLines={1}
              >
                {unresolvedSource
                  ? t("learning:reviewWorkspace.unresolvedTitle")
                  : unit.source_title}
              </Text>
            </Pressable>
          ) : null}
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
          accessibilityLabel={t("learning:reviewWorkspace.agendaForChapter", {
            title,
          })}
          accessibilityState={{ expanded }}
          accessibilityValue={{
            text: t("learning:reviewWorkspace.entries", {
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
            {formatter.formatNumber(unit.entry_count)}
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
  onOpen,
}: {
  unit: ReviewWorkspaceUnit;
  scope: ReviewWorkspaceScope;
  density: string;
  onOpen: (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const entries = useReviewBrowseReadModel({
    cache: getMobileClientCache(),
    view: "entries",
    scope: { ...scope, unit_id: unit.id },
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
            onPress={evidenceOnly ? undefined : () => onOpen(unit, entry)}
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
        <Pressable onPress={entries.actions.loadMore} style={{ padding: 12 }}>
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
  const router = useRouter();
  const params = useLocalSearchParams();
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const cache = getMobileClientCache();
  const [value, setValue] = useState<ReviewBrowseLocation>(() =>
    parseMobileReviewBrowseLocation(params),
  );
  const [query, setQuery] = useState(value.query);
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
    // Fast scrubs do not acquire chapter pages. Prepare just the highlighted
    // source after a short dwell, not every book passed on the rail.
    const timer = setTimeout(() => setPreparedSource(previewSource), 120);
    return () => clearTimeout(timer);
  }, [preview, previewSource]);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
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
  const restoreIdentity = useRef(
    params.restore === "1" ? checkpoint.identity : null,
  );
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
  const expandedBookPositions = useRef(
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
      setValue((previous) => ({ ...previous, density }));
      return;
    }
    const id = anchor.current;
    const node = id ? visibleCards.current.get(id) : undefined;
    if (!node || !id) {
      setValue((previous) => ({ ...previous, density }));
      return;
    }
    const current = authService.captureLocalAdmissionGuard();
    node.measureInWindow((_x, y) => {
      if (!current()) return;
      densityAnchor.current = {
        id,
        index: rowIds.current.indexOf(id),
        y,
        scope: checkpoint.identity,
      };
      retainedDensityAnchor.current = densityAnchor.current;
      setValue((previous) => ({ ...previous, density }));
    });
  };
  const viewability = useRef({ viewAreaCoveragePercentThreshold: 10 });
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { item: ReviewBrowseRow }[] }) => {
      anchor.current = viewableItems[0]?.item.id;
    },
  ).current;
  const saveBrowse = useCallback(() => {
    if (preview || restored.current !== checkpoint.identity) return;
    void checkpoint
      .save({
        scroll: offset.current,
        sidebar: 0,
        expanded: browseState.current.expanded,
        anchor: anchor.current,
      })
      .catch(() => undefined);
  }, [preview, checkpoint.identity, checkpoint.save]);
  const routeValue = JSON.stringify(parseMobileReviewBrowseLocation(params));
  const lastRoute = useRef(routeValue);
  useEffect(() => {
    if (lastRoute.current !== routeValue) {
      lastRoute.current = routeValue;
      const next = parseMobileReviewBrowseLocation(params);
      setValue(next);
      setQuery(next.query);
    }
  }, [routeValue]);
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
    view: value.category === "reading" ? "books" : "units",
    scope: unitScope,
    enabled: prepareUnits,
    active: focused && prepareUnits,
    pageSize: BOOK_PAGE_SIZE,
  });
  const initial =
    value.category === "reading" && !value.source ? value.initial : undefined;
  const matchingRows = useMemo(
    () =>
      initial
        ? browse.data.items.filter(
            (row) => "index_initial" in row && row.index_initial === initial,
          )
        : browse.data.items,
    [initial, browse.data.items],
  );
  const directoryCount =
    initial && sources.data.version
      ? (sources.data.initials[initial] ?? 0)
      : undefined;
  const hasMore = browse.data.hasMore && matchingRows.length !== directoryCount;
  const seekingLetterPage = Boolean(
    initial && hasMore && matchingRows.length < BOOK_PAGE_SIZE,
  );
  // The production books API pages the category. Fill the initial visible
  // window with matching books, stopping once the directory's bucket is covered.
  const { loadMore } = browse.actions;
  const { isLoading, isRefreshing, error, availability } = browse.data;
  useEffect(() => {
    if (
      focused &&
      !preview &&
      seekingLetterPage &&
      !isLoading &&
      !isRefreshing &&
      !error
    )
      loadMore();
  }, [
    focused,
    preview,
    seekingLetterPage,
    isLoading,
    isRefreshing,
    error,
    loadMore,
  ]);

  const onlyBook =
    value.category === "reading" &&
    (value.source ??
      (!preview && initial && !hasMore && !error && matchingRows.length === 1
        ? matchingRows[0].id
        : undefined));
  useEffect(() => {
    if (!onlyBook) return;
    const id = reviewBookRowId(onlyBook);
    setExpanded((ids) => (ids.includes(id) ? ids : [...ids, id]));
  }, [onlyBook]);

  // Reading acquisition/window sizes count whole books. Flatten only for the
  // existing virtualized chapter cells, anchors and local book disclosure.
  const unitItems = useMemo(
    () => matchingRows.flatMap((row) => ("units" in row ? row.units : [row])),
    [matchingRows],
  );
  const units = {
    ...browse,
    data: { ...browse.data, items: unitItems, hasMore },
  };
  const dueBook =
    initial && !preview && browse.data.eligibleTaskCount !== undefined
      ? matchingRows.find((row) => row.eligible_task_count > 0)?.id
      : undefined;
  const eligible = initial
    ? Boolean(dueBook)
    : Boolean(browse.data.eligibleTaskCount);
  const reviewCountPending =
    browse.data.eligibleTaskCount === undefined &&
    !error &&
    availability !== "restricted";
  // Keep the last confirmed appearance through previews and pending counts.
  // This visual snapshot never authorizes a Review action or starts its spinner.
  const reviewAvailable = useRef(true);
  if (!preview && !reviewCountPending) reviewAvailable.current = eligible;
  const reviewDisabled = busy || preview || query !== value.query || !eligible;
  if (units.data.value !== undefined) hasPresentedUnits.current = true;
  if (!unitScope.source_id && units.data.value !== undefined) {
    // A bounded, already-admitted category head can seed its own book filter.
    // Never reuse another book/query/account or replace a confirmed empty page.
    unfilteredUnits.current = {
      category: unitScope.category,
      query: unitScope.query,
      // Bound parent rows before flattening so a seeded book keeps its whole list.
      items: browse.data.items
        .slice(0, 24)
        .flatMap((row) => ("units" in row ? row.units : [row])),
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
  // Keep the dimmed background and its scroll position stable during scrubbing.
  // Release promotes the same highlighted query instead of starting a new one.
  const visibleUnits = preview ? previewRows.current : nextUnits;
  renderedRows.current = visibleUnits;
  const rows = useMemo(
    () => reviewBrowseRows(visibleUnits, value.category, expanded),
    [visibleUnits, value.category, expanded],
  );
  rowIds.current = rows.map((item) => item.id);
  const stickyBookHeaders = useMemo(
    () => rows.flatMap((row, index) => (row.kind === "book" ? [index] : [])),
    [rows],
  );
  useEffect(() => {
    if (!checkpoint.loaded || restored.current === checkpoint.identity) return;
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
          reviewBookRowId(item.source_id) === saved.anchor,
      ) &&
      units.data.hasMore
    ) {
      units.actions.loadMore();
      return;
    }
    if (units.data.isLoading || units.data.isRefreshing) return;
    // A chapter anchor must remain visible inside its book. Do not reopen
    // other collapsed books just because they retain an expanded agenda.
    const restoredExpanded = new Set(saved.expanded);
    if (value.category === "reading") {
      const anchoredUnit = units.data.items.find(
        (unit) => unit.id === saved.anchor,
      );
      if (anchoredUnit)
        restoredExpanded.add(reviewBookRowId(anchoredUnit.source_id));
    }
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
    units.data.items,
    units.data.hasMore,
    units.data.isLoading,
    units.data.isRefreshing,
    units.actions.loadMore,
    value.category,
  ]);
  const singleSource =
    sources.data.totalCount === 1 && Boolean(sources.data.version);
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
  useFocusedActivitySource("mobile:review-hub", activity);
  useEffect(() => {
    const timer = setTimeout(
      () => setValue((previous) => ({ ...previous, query })),
      180,
    );
    return () => clearTimeout(timer);
  }, [query]);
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
      list.current?.scrollToOffset({ offset: 0, animated: false });
    },
    [],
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
  const changeCategory = useCallback(
    (category: ReviewBrowseLocation["category"]) => {
      dismissSearch();
      setValue((previous) => ({
        ...previous,
        category,
        source: undefined,
        initial: undefined,
        query: "",
        view: "chapters",
      }));
      setQuery("");
      setExpanded([]);
      setChosenSource(null);
      list.current?.scrollToOffset({ offset: 0, animated: false });
    },
    [dismissSearch],
  );
  const categoryGesture = useMemo(() => {
    const direction = value.category === "reading" ? 1 : -1;
    const next = value.category === "reading" ? "podcast" : "reading";
    const swipe = Gesture.Pan()
      .withTestId("review-category-swipe")
      .enabled(focused && !preview && !chooser && !busy)
      .activeOffsetX(direction * 12)
      .failOffsetY([-12, 12])
      .maxPointers(1)
      .onEnd((event, success) => {
        if (!success) return;
        const distance = event.translationX * direction;
        if (
          distance >= 48 ||
          (distance >= 12 && event.velocityX * direction >= 400)
        )
          scheduleOnRN(changeCategory, next);
      });
    // Wait for horizontal intent to fail before the vertical list claims the drag.
    return Gesture.Exclusive(swipe, Gesture.Native());
  }, [value.category, focused, preview, chooser, busy, changeCategory]);
  const onExpand = useCallback((id: string) => {
    retainedDensityAnchor.current = null;
    densityAnchor.current = null;
    setExpanded((ids) =>
      ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id],
    );
  }, []);
  const onBookExpand = useCallback(
    (id: string) => {
      const collapsing = browseState.current.expanded.includes(id);
      if (!collapsing) {
        expandedBookPositions.current.set(id, {
          offset: offset.current,
          scope: checkpoint.identity,
        });
        onExpand(id);
        return;
      }
      const openedAt = expandedBookPositions.current.get(id);
      expandedBookPositions.current.delete(id);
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
  const onSource = useCallback(
    (source: string) =>
      setValue((previous) => ({
        ...previous,
        source,
        initial: undefined,
        view: "book",
      })),
    [],
  );
  const open = useCallback(
    (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => {
      if (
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
    [router, saveBrowse, dismissSearch],
  );
  const review = async () => {
    if (reviewDisabled) return;
    dismissSearch();
    setBusy(true);
    const current = authService.captureLocalAdmissionGuard();
    // The existing session API can freeze one source. Start a filtered review
    // in a book from the selected letter and retain the letter for the return.
    const reviewScope = dueBook ? { ...scope, source_id: dueBook } : scope;
    try {
      const task = await resolveReviewWorkspaceTask(cache, reviewScope);
      if (!current() || !task) return;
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
      reportMobileActionFailure(error, { operation: "review.workspace.start" });
      showNativeNotice({
        message: describeMessage("learning:reviewHub.unavailableMessage"),
        tone: "warning",
      });
    } finally {
      if (current()) setBusy(false);
    }
  };
  return (
    <MobileTabScreen testID="review-workspace">
      <View
        onTouchStart={dismissSearch}
        style={{
          flexDirection: "row",
          gap: 24,
          paddingHorizontal: 16,
          paddingTop: 16,
          borderBottomWidth: 0.5,
          borderColor: colors.border.default,
        }}
      >
        {(["reading", "podcast"] as const).map((category) => (
          <Pressable
            key={category}
            accessibilityRole="tab"
            accessibilityState={{ selected: value.category === category }}
            onPress={() => changeCategory(category)}
            style={{
              flexDirection: "row",
              gap: 6,
              alignItems: "center",
              paddingBottom: 12,
              borderBottomWidth: 2,
              borderColor:
                value.category === category
                  ? colors.action.primaryBg
                  : "transparent",
            }}
          >
            {category === "reading" ? (
              <BookOpen size={16} color={colors.text.primary} />
            ) : (
              <Headphones size={16} color={colors.text.primary} />
            )}
            <Text
              style={{
                fontSize: 14,
                color:
                  value.category === category
                    ? colors.text.primary
                    : colors.text.muted,
                fontWeight: "600",
              }}
            >
              {t(`learning:reviewWorkspace.${category}`)}
            </Text>
          </Pressable>
        ))}
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          marginHorizontal: 16,
          marginVertical: 14,
          height: 32,
        }}
      >
        <Pressable
          hitSlop={6}
          accessibilityLabel={t("learning:reviewWorkspace.search")}
          onPress={() => setSearching(true)}
          style={{
            width: 28,
            height: 32,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Search
            size={17}
            color={
              value.query ? colors.action.primaryBg : colors.text.secondary
            }
          />
        </Pressable>
        {searching ? (
          <TextInput
            autoFocus
            value={query}
            onChangeText={setQuery}
            onBlur={() => setSearching(false)}
            onSubmitEditing={dismissSearch}
            returnKeyType="search"
            placeholder={t("learning:reviewWorkspace.search")}
            placeholderTextColor={colors.text.muted}
            maxLength={200}
            style={{
              flex: 1,
              height: 32,
              paddingVertical: 0,
              fontSize: 13,
              color: colors.text.primary,
            }}
          />
        ) : (
          <View style={{ flex: 1 }} />
        )}
        {!searching ? (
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
            {(["context", "compact"] as const).map((density) => {
              const selected = value.density === density;
              const Icon = density === "context" ? LayoutList : List;
              return (
                <StyledPressable
                  key={density}
                  hitSlop={{ top: 9, bottom: 9 }}
                  accessibilityRole="button"
                  accessibilityLabel={t(`learning:reviewWorkspace.${density}`)}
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
          accessibilityLabel={t("learning:reviewWorkspace.review")}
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
            {t("learning:reviewWorkspace.review")}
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
      <View style={{ flex: 1 }} onTouchStart={dismissSearch}>
        <Animated.View
          ref={viewport}
          collapsable={false}
          pointerEvents={preview ? "none" : "auto"}
          importantForAccessibility={preview ? "no-hide-descendants" : "auto"}
          style={[
            {
              flex: 1,
              paddingLeft: singleSource ? 16 : 40,
              paddingRight: 16,
            },
            contentStyle,
          ]}
        >
          <GestureDetector gesture={categoryGesture}>
            <FlatList
              ref={list}
              showsVerticalScrollIndicator={false}
              data={rows}
              stickyHeaderIndices={stickyBookHeaders}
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
                item.kind === "book"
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
                  {item.kind === "book" ? (
                    <BookHeader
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
                      onExpand={onBookExpand}
                    />
                  ) : (
                    <UnitRow
                      unit={item.unit}
                      sourceMaterialStatus={
                        (
                          sources.data.items.find(
                            (source) => source.id === item.unit.source_id,
                          ) ??
                          (chosenSource?.id === item.unit.source_id
                            ? chosenSource
                            : undefined)
                        )?.material_status
                      }
                      scope={scope}
                      density={value.density}
                      expanded={expanded.includes(item.id)}
                      grouped={item.grouped}
                      lastInBook={item.lastInBook}
                      onExpand={onExpand}
                      onOpen={open}
                      onSource={onSource}
                    />
                  )}
                </View>
              )}
              initialNumToRender={6}
              windowSize={7}
              maxToRenderPerBatch={6}
              keyboardShouldPersistTaps="handled"
              onScrollBeginDrag={() => {
                setPaginationScope(checkpoint.identity);
                restoreIdentity.current = null;
                restored.current = checkpoint.identity;
                retainedDensityAnchor.current = null;
                densityAnchor.current = null;
                dismissSearch();
              }}
              onEndReached={
                !preview &&
                units.data.hasMore &&
                paginationScope === checkpoint.identity
                  ? units.actions.loadMore
                  : undefined
              }
              onEndReachedThreshold={0.6}
              contentContainerStyle={{ paddingBottom: 110 }}
              ListHeaderComponent={
                value.category === "podcast" ? (
                  <ReviewPodcastUploadStatus />
                ) : null
              }
              ListEmptyComponent={
                preview ||
                (!initial &&
                  isLoading &&
                  hasPresentedUnits.current) ? null : isLoading ||
                  (seekingLetterPage && isRefreshing) ? (
                  <ReviewHubLoadingState />
                ) : (
                  <Text
                    style={{
                      paddingVertical: 48,
                      textAlign: "center",
                      color: colors.text.muted,
                    }}
                  >
                    {t(
                      units.data.error
                        ? "learning:reviewHub.unavailableMessage"
                        : "learning:reviewWorkspace.empty",
                    )}
                  </Text>
                )
              }
              ListFooterComponent={
                preview || units.data.isLoading ? null : paginationScope ===
                    checkpoint.identity &&
                  units.data.isRefreshing &&
                  visibleUnits.length > 0 ? (
                  <ActivityIndicator
                    color={colors.text.muted}
                    style={{ margin: 12 }}
                  />
                ) : units.data.error ? (
                  <Pressable
                    onPress={() => void units.actions.refresh()}
                    style={{ padding: 12 }}
                  >
                    <Text style={{ color: colors.action.primaryBg }}>
                      {t("common:actions.retry")}
                    </Text>
                  </Pressable>
                ) : units.data.hasMore ? (
                  <Pressable
                    accessible
                    accessibilityRole="button"
                    disabled={units.data.isRefreshing}
                    onPress={() => {
                      setPaginationScope(checkpoint.identity);
                      void units.actions.loadMore();
                    }}
                    style={{ padding: 16, alignItems: "center" }}
                  >
                    <Text style={{ color: colors.text.secondary }}>
                      {t("learning:reviewWorkspace.loadMore")}
                    </Text>
                  </Pressable>
                ) : null
              }
            />
          </GestureDetector>
        </Animated.View>
        {!singleSource || initial ? (
          <ReviewSourceIndex
            category={value.category}
            initials={sources.data.initials}
            directory={sources.data.items}
            selected={value.source}
            selectedInitial={initial}
            chooser={chooser}
            onOpenChooser={openChooser}
            onCloseChooser={closeChooser}
            onChoose={choose}
            onChooseInitial={
              value.category === "reading" ? chooseInitial : undefined
            }
            onPreview={setSourcePreview}
            onHighlight={setPreviewSource}
          />
        ) : null}
      </View>
    </MobileTabScreen>
  );
}
