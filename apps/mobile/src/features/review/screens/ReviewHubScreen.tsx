import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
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
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import {
  BookOpen,
  Headphones,
  Search,
  Library,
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
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { rgbaToken } from "../../../styles/tokens";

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
const UnitCard = memo(function UnitCard({
  unit,
  sourceMaterialStatus,
  scope,
  density,
  expanded,
  onExpand,
  onOpen,
  onSource,
}: {
  unit: ReviewWorkspaceUnit;
  sourceMaterialStatus?: ReviewWorkspaceSource["material_status"];
  scope: ReviewWorkspaceScope;
  density: string;
  expanded: boolean;
  onExpand: (id: string) => void;
  onOpen: (unit: ReviewWorkspaceUnit, entry?: ReviewWorkspaceEntry) => void;
  onSource: (id: string) => void;
}) {
  const { t } = useI18n();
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
        borderWidth: 1,
        borderColor: colors.border.default,
        backgroundColor: colors.surface.card,
        borderRadius: 12,
        marginBottom: 12,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          padding: 12,
          gap: 10,
        }}
      >
        {unit.cover_url ? (
          <CachedCoverImage
            source={{ uri: resolveSourceCoverUrl(unit.cover_url) }}
            contentFit="cover"
            style={{
              width: 36,
              height: scope.category === "reading" ? 50 : 36,
              borderRadius: 4,
            }}
          />
        ) : null}
        <View style={{ flex: 1 }}>
          <Pressable onPress={() => onSource(unit.source_id)} hitSlop={6}>
            <Text
              style={{ color: colors.text.muted, fontSize: 11 }}
              numberOfLines={1}
            >
              {unresolvedSource
                ? t("learning:reviewWorkspace.unresolvedTitle")
                : unit.source_title}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => (unresolved ? onExpand(unit.id) : onOpen(unit))}
            accessibilityState={unresolved ? { expanded } : undefined}
            style={{ paddingTop: 5 }}
          >
            <Text
              style={{
                color: colors.text.primary,
                fontSize: 15,
                fontWeight: "600",
                lineHeight: 21,
              }}
            >
              {title}
            </Text>
            <Text
              style={{ color: colors.text.muted, fontSize: 11, marginTop: 5 }}
            >
              {t("learning:reviewWorkspace.entries", {
                count: unit.entry_count,
              })}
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
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t("learning:reviewWorkspace.agendaForChapter", {
            title,
          })}
          accessibilityState={{ expanded }}
          onPress={() => onExpand(unit.id)}
          style={{ padding: 4 }}
        >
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
  const [refreshingScope, setRefreshingScope] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const browseState = useRef({ value, expanded });
  browseState.current = { value, expanded };
  const closeChooser = useCallback(() => setChooser(false), []);
  const list = useRef<FlatList<ReviewWorkspaceUnit>>(null);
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
  const unitIds = useRef<string[]>([]);
  // A compact list may clamp at its end. Keep the requested content anchor
  // across toggles until an actual drag establishes a new reading position.
  const retainedDensityAnchor = useRef<typeof densityAnchor.current>(null);
  const alignDensityAnchor = useCallback(() => {
    const pending = densityAnchor.current;
    if (!pending || pending.scope !== checkpoint.identity) return;
    viewport.current?.measureInWindow((_x, top) => {
      if (densityAnchor.current !== pending) return;
      const index = unitIds.current.indexOf(pending.id);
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
        index: unitIds.current.indexOf(id),
        y,
        scope: checkpoint.identity,
      };
      retainedDensityAnchor.current = densityAnchor.current;
      setValue((previous) => ({ ...previous, density }));
    });
  };
  const viewability = useRef({ viewAreaCoveragePercentThreshold: 10 });
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { item: ReviewWorkspaceUnit }[] }) => {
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
  const units = useReviewBrowseReadModel({
    cache,
    view: "units",
    scope: unitScope,
    enabled: prepareUnits,
    active: focused && prepareUnits,
  });
  const reviewCountPending =
    units.data.eligibleTaskCount === undefined &&
    !units.data.error &&
    units.data.availability !== "restricted";
  // Preview queries may temporarily have no count. Retain the last confirmed
  // appearance, but never use this visual snapshot to authorize a Review action.
  const reviewAvailable = useRef(true);
  if (!preview && !reviewCountPending) {
    reviewAvailable.current = Boolean(units.data.eligibleTaskCount);
  }
  const reviewDisabled =
    busy || preview || query !== value.query || !units.data.eligibleTaskCount;
  const reviewLoading = busy || (!preview && reviewCountPending);
  if (units.data.value !== undefined) hasPresentedUnits.current = true;
  if (!unitScope.source_id && units.data.value !== undefined) {
    // A bounded, already-admitted category head can seed its own book filter.
    // Never reuse another book/query/account or replace a confirmed empty page.
    unfilteredUnits.current = {
      category: unitScope.category,
      query: unitScope.query,
      items: units.data.items.slice(0, 24),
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
  unitIds.current = visibleUnits.map((item) => item.id);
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
      !units.data.items.some((item) => item.id === saved.anchor) &&
      units.data.hasMore
    ) {
      units.actions.loadMore();
      return;
    }
    if (units.data.isLoading || units.data.isRefreshing) return;
    setExpanded(saved.expanded);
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
      setValue((previous) => ({ ...previous, source, view: "chapters" }));
      list.current?.scrollToOffset({ offset: 0, animated: false });
    },
    [],
  );
  const onExpand = useCallback(
    (id: string) =>
      setExpanded((ids) =>
        ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id],
      ),
    [],
  );
  const onSource = useCallback(
    (source: string) =>
      setValue((previous) => ({ ...previous, source, view: "book" })),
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
    try {
      const task = await resolveReviewWorkspaceTask(cache, scope);
      if (!current() || !task) return;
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
              scope,
              returnTo: reviewReturnHref(value),
            }),
          ) as never,
        );
      } else
        router.push(
          mobileRoutes.readingChapter(
            task.unit_id,
            reviewChapterParams(
              scope,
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
  const pullRefreshing = refreshingScope === checkpoint.identity;
  const showBackgroundLoading = !preview && !pullRefreshing;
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
            onPress={() => {
              dismissSearch();
              setValue((previous) => ({
                ...previous,
                category,
                source: undefined,
                query: "",
                view: "chapters",
              }));
              setQuery("");
              setExpanded([]);
            }}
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
          accessibilityState={{ disabled: reviewDisabled, busy: reviewLoading }}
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
              opacity: reviewLoading ? 0 : 1,
            }}
          >
            {t("learning:reviewWorkspace.review")}
          </Text>
          {reviewLoading ? (
            <ActivityIndicator
              color={colors.text.inverse}
              size="small"
              style={{ position: "absolute" }}
            />
          ) : null}
        </Pressable>
      </View>
      {!singleSource ? (
        <Pressable
          accessible
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={t("learning:reviewWorkspace.chooseSource")}
          accessibilityState={{
            expanded: chooser,
            selected: Boolean(value.source),
          }}
          onPress={() => {
            dismissSearch();
            setChooser(true);
          }}
          style={{
            alignSelf: "flex-start",
            marginLeft: 8,
            marginBottom: 10,
            width: 32,
            height: 32,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Library
            size={16}
            color={
              value.source ? colors.action.primaryBg : colors.text.secondary
            }
          />
        </Pressable>
      ) : null}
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
          <FlatList
            ref={list}
            showsVerticalScrollIndicator={false}
            data={visibleUnits}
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
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => (
              <View
                collapsable={false}
                ref={(node) => {
                  if (node) visibleCards.current.set(item.id, node);
                  else visibleCards.current.delete(item.id);
                }}
                onLayout={scheduleDensityAlignment}
              >
                <UnitCard
                  unit={item}
                  sourceMaterialStatus={
                    (
                      sources.data.items.find(
                        (source) => source.id === item.source_id,
                      ) ??
                      (chosenSource?.id === item.source_id
                        ? chosenSource
                        : undefined)
                    )?.material_status
                  }
                  scope={scope}
                  density={value.density}
                  expanded={expanded.includes(item.id)}
                  onExpand={onExpand}
                  onOpen={open}
                  onSource={onSource}
                />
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
              !preview && paginationScope === checkpoint.identity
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
            refreshing={!preview && pullRefreshing}
            onRefresh={() => {
              if (preview || refreshingScope === checkpoint.identity) return;
              const identity = checkpoint.identity;
              setRefreshingScope(identity);
              void units.actions
                .refresh()
                .catch(() => undefined)
                .finally(() => {
                  setRefreshingScope((current) =>
                    current === identity ? null : current,
                  );
                });
            }}
            ListEmptyComponent={
              !showBackgroundLoading ||
              (units.data.isLoading && hasPresentedUnits.current) ? null : units
                  .data.isLoading ? (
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
              !showBackgroundLoading ||
              units.data.isLoading ? null : paginationScope ===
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
              ) : null
            }
          />
        </Animated.View>
        {!singleSource ? (
          <ReviewSourceIndex
            category={value.category}
            initials={sources.data.initials}
            directory={sources.data.items}
            selected={value.source}
            chooser={chooser}
            onCloseChooser={closeChooser}
            onChoose={choose}
            onPreview={setSourcePreview}
            onHighlight={setPreviewSource}
          />
        ) : null}
      </View>
    </MobileTabScreen>
  );
}
