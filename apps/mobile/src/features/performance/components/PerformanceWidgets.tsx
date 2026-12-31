import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  I18nManager,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  VirtualizedList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewToken,
} from "react-native";
import { useSafePaneWidth } from "../../../lib/mobileWindowInsets";
import {
  canAnchorViewport,
  ReadingAnchor,
} from "../../../../modules/reading-end-anchor";
import {
  ChromeFontScale,
  ChromeText as Text,
} from "../../../components/ui/ChromeText";
import { buildPodcastFeedArtworkPath } from "@noquitlingo/api";
import { type LocaleFormatter, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { Circle, Path, Svg } from "react-native-svg";
import {
  buildLearningActivityScale,
  getLearningActivityLevel,
  toLearningActivityMinutes,
  type LearningActivityLevel,
} from "@noquitlingo/shared";

import { StyledPressable } from "../../../components/ui/StyledPressable";
import { PodcastArtworkImage } from "../../podcast/PodcastArtworkImage";
import { StatsChartRevealPlot } from "./StatsChartReveal";
import {
  createHeatmapMountBudget,
  type HeatmapMountBudget,
} from "./heatmapMountBudget";
import { podcastStylesByTheme } from "../../../components/podcast/podcastStyles";
import { rgbaToken } from "../../../styles/tokens";
import { resolveAssetUrl } from "../../../utils/navHelpers";
import {
  useMobileTheme,
  useThemedStyles,
  useThemedValue,
} from "../../../theme/mobileThemeContext";
import {
  createThemedStyles,
  createThemedValues,
} from "../../../theme/mobileTheme";

const nativeOnly = { cssInterop: false } as const;
const HEATMAP_CELL_SIZE = 11;
const HEATMAP_CELL_GAP = 3;
const HEATMAP_WEEK_WIDTH = HEATMAP_CELL_SIZE + HEATMAP_CELL_GAP;
const HEATMAP_GRID_HEIGHT = 7 * HEATMAP_CELL_SIZE + 6 * HEATMAP_CELL_GAP;
const HEATMAP_WEEKDAY_WIDTH = 26;
// Keep the first commit small in all three retained panes. VirtualizedList can
// still expand its visible window at once; cell bodies have a separate budget.
const HEATMAP_MOUNT_WEEKS = 1;
export const PODCAST_RANKING_ROW_MIN_HEIGHT = 96;

export interface CurvePoint {
  day: number;
  retention: number | null;
}

export interface MemoryCurveData {
  actual: CurvePoint[];
  ebbinghaus: CurvePoint[];
  total_words_analyzed: number;
}

export interface DailyStudyEntry {
  date: string;
  label?: string;
  period_start?: string;
  period_end?: string;
  total: number;
  reading: number;
  visual_reading?: number;
  youtube?: number;
  sentence_study: number;
  voice: number;
  sentence_review?: number;
  article_review?: number;
  review?: number;
  podcast?: number;
  podcast_normal?: number;
  podcast_intensive?: number;
}

export interface PodcastChannelEntry {
  feed_id: number;
  title: string;
  image_url?: string | null;
  total_seconds: number;
  total_minutes: number;
}

type StudyTimeSeriesKey =
  | "reading"
  | "sentence"
  | "visual"
  | "youtube"
  | "voice"
  | "review"
  | "podcastNormal"
  | "podcastIntensive";

interface ActivityCell {
  date: string;
  count: number;
  level: LearningActivityLevel;
}

const DAILY_TREND_PLOT_HEIGHT = 160;
const DAILY_TREND_SIDE_PADDING_PX = 8;
const DAILY_TREND_END_PADDING_PX = 2;
const HEATMAP_END_PADDING_PX = 20;
const MONTH_LABEL_WIDTH = 48;

const styles = createThemedStyles(({ colors, themeId }) => {
  const { STYLE_PODCAST_EPISODE_LIST_ROW } = podcastStylesByTheme[themeId];

  return {
    sectionSurface: {
      backgroundColor: rgbaToken(colors.surface.cardRgb, 0.95),
      borderWidth: 1,
      borderColor: colors.border.subtle,
    },
    sectionIconChip: {
      backgroundColor: rgbaToken(colors.status.infoRgb, 0.1),
      borderWidth: 1,
      borderColor: rgbaToken(colors.status.infoRgb, 0.2),
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    heatmapMonthLabel: {
      textAlign: "left",
      minWidth: 28,
      width: MONTH_LABEL_WIDTH,
    },
    heatmapCell: {
      borderCurve: "continuous",
      borderRadius: 2,
    },
    heatmapCellSelected: {
      borderColor: colors.text.primary,
      borderWidth: 1,
    },
    heatmapSelectionSummary: {
      alignItems: "center",
      borderColor: colors.border.subtle,
      borderCurve: "continuous",
      borderRadius: 10,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      marginTop: 12,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    heatmapLegendItems: {
      alignItems: "center",
      alignSelf: "flex-end",
      flexDirection: "row",
      flexWrap: "nowrap",
      gap: 4,
      justifyContent: "flex-end",
      marginTop: 12,
    },
    heatmapLegendSwatch: {
      borderColor: colors.border.subtle,
      borderCurve: "continuous",
      borderRadius: 2,
      borderWidth: 1,
      height: 12,
      width: 12,
    },
    podcastRankingSummary: {
      alignItems: "center",
      borderBottomColor: colors.border.subtle,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      justifyContent: "flex-end",
      paddingBottom: 9,
      paddingHorizontal: 6,
    },
    podcastRankingRow: {
      ...STYLE_PODCAST_EPISODE_LIST_ROW,
      alignItems: "flex-start",
      flexDirection: "row",
      minHeight: PODCAST_RANKING_ROW_MIN_HEIGHT,
      paddingHorizontal: 6,
      paddingVertical: 8,
    },
    podcastRankingArtworkShell: {
      backgroundColor: colors.surface.raised,
      borderRadius: 10,
      height: 80,
      overflow: "hidden",
      position: "relative",
      width: 80,
    },
    podcastRankingArtwork: {
      height: 80,
      width: 80,
    },
    podcastRankingBadge: {
      alignItems: "center",
      backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.72),
      borderRadius: 999,
      bottom: 5,
      height: 24,
      justifyContent: "center",
      position: "absolute",
      end: 5,
      width: 24,
    },
    podcastRankingBody: {
      flex: 1,
      justifyContent: "space-between",
      marginStart: 10,
      minHeight: 80,
      minWidth: 0,
    },
    podcastRankingTitle: {
      color: colors.text.primary,
      fontSize: 14,
      fontWeight: "600",
      lineHeight: 18,
    },
    podcastRankingMetrics: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      columnGap: 10,
      rowGap: 2,
      justifyContent: "space-between",
    },
    podcastRankingProgressTrack: {
      backgroundColor: colors.surface.raised,
      borderRadius: 999,
      height: 4,
      marginTop: 6,
      overflow: "hidden",
    },
    podcastRankingProgressFill: {
      backgroundColor: colors.data.studyTimePodcast,
      borderRadius: 999,
      height: "100%",
    },
  };
});

const toDateKey = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const parseDateKey = (dateKey: string): Date => {
  const [year, month, day] = dateKey.split("-").map((part) => Number(part));
  return new Date(year, (month || 1) - 1, day || 1);
};

const startOfDay = (date: Date): Date => {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
};

const addDays = (date: Date, days: number): Date => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  return new Date(date.getTime() + days * DAY_MS);
};

const getPodcastNormalSeconds = (day: DailyStudyEntry) =>
  day.podcast_normal ?? day.podcast ?? 0;

const getPodcastIntensiveSeconds = (day: DailyStudyEntry) =>
  day.podcast_intensive ?? 0;

const formatStudyDuration = (
  formatter: LocaleFormatter,
  seconds: number,
  smallestUnit: "minute" | "second" = "second",
): string =>
  formatter.formatDuration(Math.max(0, seconds), {
    maxUnits: 2,
    unitDisplay: "narrow",
    smallestUnit,
  });

const formatStudyPeriod = (
  formatter: LocaleFormatter,
  entry: Pick<
    DailyStudyEntry,
    "date" | "label" | "period_start" | "period_end"
  >,
): string => {
  if (entry.label && !/^\d{4}-\d{2}(?:-\d{2})?$/.test(entry.label)) {
    return entry.label;
  }

  if (/^\d{4}-\d{2}$/.test(entry.label ?? "")) {
    return (
      formatter.formatCalendarDate(`${entry.label}-01`, {
        year: "numeric",
        month: "short",
      }) ||
      entry.label ||
      entry.date
    );
  }

  const start = entry.period_start ?? entry.date;
  if (entry.period_end && entry.period_end !== start) {
    const startLabel = formatter.formatCalendarDate(start, {
      month: "short",
      day: "numeric",
    });
    const endLabel = formatter.formatCalendarDate(entry.period_end, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    if (startLabel && endLabel) return `${startLabel} – ${endLabel}`;
  }

  return (
    formatter.formatCalendarDate(entry.date, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }) ||
    entry.label ||
    entry.date
  );
};

export const performanceThemeValuesByTheme = createThemedValues(
  ({ colors }) => {
    const chartColors = {
      reading: colors.data.studyTimeReading,
      review: colors.data.studyTimeReview,
      sentence: colors.data.studyTimeSentence,
      youtube: colors.data.studyTimeYoutube,
      voice: colors.data.studyTimeVoice,
      podcast: colors.data.studyTimePodcast,
      podcastIntensive: colors.data.studyTimePodcastIntensive,
      visual: colors.data.studyTimeVisual,
    };
    const contributionColors = [
      colors.surface.subtle,
      rgbaToken(colors.status.successRgb, 0.24),
      rgbaToken(colors.status.successRgb, 0.46),
      rgbaToken(colors.status.successRgb, 0.68),
      colors.status.success,
    ];
    const studyTimeSeries: Array<{
      key: StudyTimeSeriesKey;
      labelKey: MessageKey;
      color: string;
      getSeconds: (day: DailyStudyEntry) => number;
    }> = [
      {
        key: "reading",
        labelKey: "learning:performance.series.reading",
        color: chartColors.reading,
        getSeconds: (day) => day.reading,
      },
      {
        key: "sentence",
        labelKey: "learning:performance.series.sentence",
        color: chartColors.sentence,
        getSeconds: (day) => day.sentence_study,
      },
      {
        key: "visual",
        labelKey: "learning:performance.series.visual",
        color: chartColors.visual,
        getSeconds: (day) => day.visual_reading || 0,
      },
      {
        key: "youtube",
        labelKey: "learning:performance.series.youtube",
        color: chartColors.youtube,
        getSeconds: (day) => day.youtube ?? 0,
      },
      {
        key: "voice",
        labelKey: "learning:performance.series.voice",
        color: chartColors.voice,
        getSeconds: (day) => day.voice,
      },
      {
        key: "review",
        labelKey: "learning:performance.series.review",
        color: chartColors.review,
        getSeconds: (day) => day.review || 0,
      },
      {
        key: "podcastNormal",
        labelKey: "learning:performance.series.podcastNormal",
        color: chartColors.podcast,
        getSeconds: getPodcastNormalSeconds,
      },
      {
        key: "podcastIntensive",
        labelKey: "learning:performance.series.podcastIntensiveShort",
        color: chartColors.podcastIntensive,
        getSeconds: getPodcastIntensiveSeconds,
      },
    ];

    return { chartColors, contributionColors, studyTimeSeries };
  },
);

export function usePerformanceThemeValues() {
  return useThemedValue(performanceThemeValuesByTheme);
}

export const SectionCard = ({
  title,
  icon,
  action,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) => {
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      className="relative overflow-hidden rounded-2xl mb-6"
      testID="performance-section-card"
      style={themedStyles.sectionSurface}
    >
      <View className="p-4">
        <View className="flex-row items-center justify-between gap-3 mb-4">
          <View className="flex-row items-center flex-1 min-w-0 gap-3">
            {icon ? (
              <View style={themedStyles.sectionIconChip}>{icon}</View>
            ) : null}
            <Text className="flex-shrink text-text-primary text-lg font-serif font-bold tracking-tight">
              {title}
            </Text>
          </View>
          {action ? <View>{action}</View> : null}
        </View>
        {children}
      </View>
    </View>
  );
};

export const DailyTrendChart = memo(function DailyTrendChart({
  dailyData,
  emptyMessage,
  rangeKey,
}: {
  dailyData: DailyStudyEntry[];
  emptyMessage?: string;
  /** Reset range-specific interaction without recreating the native chart. */
  rangeKey?: string;
}) {
  const { formatter, t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const { studyTimeSeries } = usePerformanceThemeValues();
  const fontScale = useContext(ChromeFontScale);
  const paneWidth = useSafePaneWidth();
  const stackDetails = paneWidth > 0 && paneWidth < 80 + 2 * 118 * fontScale;
  const scrollRef = useRef<ScrollView | null>(null);
  const initialAlignmentRef = useRef({
    rangeKey,
    extent: "",
    userOwned: false,
  });
  const [interaction, setInteraction] = useState(() => ({
    rangeKey,
    selectedBarIndex: null as number | null,
    hiddenSeries: new Set<StudyTimeSeriesKey>(),
  }));
  const { selectedBarIndex, hiddenSeries } = interaction;
  useLayoutEffect(() => {
    if (initialAlignmentRef.current.rangeKey === rangeKey) return;
    initialAlignmentRef.current = { rangeKey, extent: "", userOwned: false };
    // Same-size ranges need a reset too; changed extents settle through the
    // existing content-size callback. Ordinary data updates never reset a drag.
    scrollRef.current?.scrollToEnd({ animated: false });
  }, [rangeKey]);

  const sortedData = useMemo(
    () =>
      [...dailyData].sort((a, b) =>
        a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
      ),
    [dailyData],
  );
  // Restart this render before constructing children, not after committing old
  // interaction state against a new range. The native tree remains mounted.
  if (interaction.rangeKey !== rangeKey) {
    setInteraction({
      rangeKey,
      selectedBarIndex: null,
      hiddenSeries: new Set(),
    });
    return null;
  }

  const toggleSeries = (key: StudyTimeSeriesKey) => {
    setInteraction((current) => {
      const next = new Set(current.hiddenSeries);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...current, hiddenSeries: next };
    });
  };
  const visibleSeries = studyTimeSeries.filter(
    ({ key }) => !hiddenSeries.has(key),
  );

  // Resolve the default during render so the details panel is present on the
  // first data commit instead of changing the card height in a later effect.
  const activeBarIndex =
    sortedData.length === 0
      ? null
      : selectedBarIndex === null || selectedBarIndex >= sortedData.length
        ? sortedData.length - 1
        : selectedBarIndex;

  const axes = {
    borderStartWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.border.default,
  };
  const zeroDuration = formatStudyDuration(formatter, 0, "minute");
  const originLabel = (
    <Text
      className="self-end text-[10px] font-mono text-text-muted"
      style={{ minWidth: 20, marginEnd: 8 }}
    >
      {zeroDuration}
    </Text>
  );

  const maxTotal = Math.max(...sortedData.map((d) => Number(d.total || 0)), 1);
  const barGap = 3;
  const minBarWidth = 8;
  const maxBarWidth = 32;
  const chartHorizontalInset =
    DAILY_TREND_SIDE_PADDING_PX * 2 + DAILY_TREND_END_PADDING_PX;
  // Native flex fills short ranges and keeps long ranges scrollable without
  // first mounting guessed-width bars, then rebuilding every bar after layout.
  const minimumContentWidth =
    sortedData.length * minBarWidth +
    (sortedData.length - 1) * barGap +
    chartHorizontalInset +
    1; // The plot's left border also occupies layout space.
  const activeDay =
    activeBarIndex !== null && activeBarIndex < sortedData.length
      ? sortedData[activeBarIndex]
      : null;

  const plot =
    sortedData.length === 0 ? (
      <View className="flex-row">
        {originLabel}
        <View
          {...nativeOnly}
          testID="daily-trend-plot"
          style={{
            ...axes,
            flex: 1,
            minHeight: DAILY_TREND_PLOT_HEIGHT,
            justifyContent: "center",
            padding: 12,
          }}
        >
          <Text className="text-center text-sm text-text-secondary">
            {emptyMessage ?? t("learning:performance.chart.noData")}
          </Text>
        </View>
      </View>
    ) : (
      <View className="flex-row">
        {originLabel}
        <View className="flex-1">
          <Text className="self-start mb-1 text-[10px] font-mono text-text-muted">
            {formatStudyDuration(formatter, maxTotal, "minute")}
          </Text>
          <StatsChartRevealPlot
            testID="daily-trend-plot"
            reservedHeight={DAILY_TREND_PLOT_HEIGHT + 4}
          >
            <ScrollView
              ref={scrollRef}
              scrollsToTop={false}
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ flexGrow: 1 }}
              className="pb-1"
              onScrollBeginDrag={() => {
                initialAlignmentRef.current.userOwned = true;
              }}
              onContentSizeChange={(width, height) => {
                const alignment = initialAlignmentRef.current;
                const extent = `${width}:${height}`;
                if (
                  alignment.userOwned ||
                  width <= 0 ||
                  height <= 0 ||
                  alignment.extent === extent
                )
                  return;
                // Initial geometry may settle twice. After a user starts scrolling,
                // neither a repeated layout nor fresh data may pull them to the end.
                alignment.extent = extent;
                // For a fitting range the native end is already x=0.
                scrollRef.current?.scrollToEnd({ animated: false });
              }}
            >
              <View
                {...nativeOnly}
                testID="daily-trend-plot"
                style={{
                  ...axes,
                  position: "relative",
                  height: DAILY_TREND_PLOT_HEIGHT,
                  flexDirection: "row",
                  alignItems: "flex-end",
                  minWidth: minimumContentWidth,
                  flexGrow: 1,
                  paddingLeft: DAILY_TREND_SIDE_PADDING_PX,
                  paddingRight:
                    DAILY_TREND_SIDE_PADDING_PX + DAILY_TREND_END_PADDING_PX,
                }}
              >
                {sortedData.map((d, idx) => {
                  const safeTotal = d.total > 0 ? d.total : 1;
                  const barHeight =
                    d.total > 0 ? Math.max((d.total / maxTotal) * 100, 2) : 0;
                  const active = activeBarIndex === idx;

                  return (
                    <StyledPressable
                      {...nativeOnly}
                      key={d.date}
                      onPress={() =>
                        setInteraction((current) => ({
                          ...current,
                          selectedBarIndex: idx,
                        }))
                      }
                      style={({ pressed }) => ({
                        alignItems: "center",
                        justifyContent: "flex-end",
                        height: "100%",
                        minWidth: minBarWidth,
                        flexGrow: 1,
                        marginRight: idx === sortedData.length - 1 ? 0 : barGap,
                        opacity: pressed ? 0.85 : 1,
                      })}
                      accessibilityLabel={t(
                        "learning:performance.chart.viewDetails",
                        { period: formatStudyPeriod(formatter, d) },
                      )}
                    >
                      <View
                        {...nativeOnly}
                        testID="daily-trend-segment-stack"
                        style={{
                          width: "100%",
                          maxWidth: maxBarWidth,
                          overflow: "hidden",
                          borderTopLeftRadius: 2,
                          borderTopRightRadius: 2,
                          height: `${barHeight}%`,
                          justifyContent: "flex-end",
                          borderWidth: 1,
                          borderColor: active
                            ? colors.status.info
                            : "transparent",
                        }}
                      >
                        {visibleSeries.map((series) => {
                          const seconds = series.getSeconds(d);
                          // Skip zero-height native views to avoid unnecessary layout.
                          return seconds > 0 ? (
                            <View
                              {...nativeOnly}
                              key={series.key}
                              testID={`daily-trend-segment-${series.key}`}
                              style={{
                                height: `${(seconds / safeTotal) * 100}%`,
                                backgroundColor: series.color,
                              }}
                            />
                          ) : null;
                        })}
                      </View>
                    </StyledPressable>
                  );
                })}
              </View>
            </ScrollView>
          </StatsChartRevealPlot>
        </View>
      </View>
    );

  return (
    <View>
      {plot}

      <View
        className="mt-3 border-t border-border-subtle pt-3"
        style={nativeWindFallbacks.borderTopSubtle}
      >
        {activeDay ? (
          <View className="mb-2 flex-row flex-wrap items-center justify-between gap-x-2">
            <Text className="text-text-primary text-xs font-mono font-bold tracking-wider">
              {formatStudyPeriod(formatter, activeDay)}
            </Text>
            <Text className="text-text-primary text-xs font-mono font-bold">
              {t("learning:performance.chart.total", {
                duration: formatStudyDuration(
                  formatter,
                  activeDay.total,
                  "minute",
                ),
              })}
            </Text>
          </View>
        ) : null}
        <View
          testID="daily-trend-activity-details"
          style={
            stackDetails
              ? undefined
              : {
                  flexDirection: "row",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                }
          }
        >
          {studyTimeSeries.map((series) => {
            const label = t(series.labelKey);
            const duration = activeDay
              ? formatStudyDuration(
                  formatter,
                  series.getSeconds(activeDay),
                  "minute",
                )
              : zeroDuration;
            const hidden = !!activeDay && hiddenSeries.has(series.key);
            const color = hidden ? colors.text.muted : series.color;
            const details = (
              <>
                <View
                  {...nativeOnly}
                  testID={`daily-trend-swatch-${series.key}`}
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 2,
                    flexShrink: 0,
                    borderColor: series.color,
                    borderWidth: 1,
                    backgroundColor: hidden ? "transparent" : series.color,
                  }}
                />
                <Text
                  className="text-[11px]"
                  style={{ color, flex: 1, minWidth: 0 }}
                >
                  {label}
                </Text>
                <Text
                  className="text-[11px]"
                  style={{ color, flexShrink: 0, maxWidth: "50%" }}
                >
                  {duration}
                </Text>
              </>
            );

            if (!activeDay) {
              return (
                <View
                  key={series.key}
                  accessible
                  className="mb-1 flex-row items-center gap-1"
                  style={stackDetails ? undefined : { width: "48%" }}
                >
                  {details}
                </View>
              );
            }

            return (
              <StyledPressable
                key={series.key}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityValue={{ text: duration }}
                accessibilityState={{ selected: !hidden }}
                accessibilityHint={t(
                  hidden
                    ? "learning:performance.chart.showSeries"
                    : "learning:performance.chart.hideSeries",
                  { series: label },
                )}
                onPress={() => toggleSeries(series.key)}
                hitSlop={{ top: 2, bottom: 2 }}
                className="mb-1 flex-row items-center gap-1"
                style={({ pressed }) => ({
                  width: stackDetails ? undefined : "48%",
                  borderRadius: 6,
                  backgroundColor: pressed ? colors.surface.subtle : undefined,
                })}
              >
                {details}
              </StyledPressable>
            );
          })}
        </View>
      </View>
    </View>
  );
});

const HeatmapWeekdayLabels = memo(function HeatmapWeekdayLabels({
  labels,
}: {
  labels: string[];
}) {
  return (
    <View style={{ width: 22, marginRight: 4 }}>
      {labels.map((label, index) => (
        <View
          key={`weekday-${index}`}
          style={{
            height: HEATMAP_CELL_SIZE,
            marginBottom: index < 6 ? HEATMAP_CELL_GAP : 0,
          }}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            className="text-[9px] text-text-muted"
            maxFontSizeMultiplier={1.15}
          >
            {label}
          </Text>
        </View>
      ))}
    </View>
  );
});

const HeatmapWeek = memo(function HeatmapWeek({
  column,
  selectedRow,
  colors,
  monthLabel,
  onSelect,
  index,
  initiallyMounted,
  mountBudget,
  onCellsLayout,
}: {
  column: Array<ActivityCell | null>;
  selectedRow: number;
  colors: string[];
  monthLabel: string;
  onSelect: (date: string) => void;
  index: number;
  initiallyMounted: boolean;
  mountBudget: HeatmapMountBudget;
  onCellsLayout: (index: number, mounted: boolean) => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  const [cellsMounted, setCellsMounted] = useState(initiallyMounted);
  const nativeLayout = useRef(false);
  const live = useRef(true);
  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    live.current = true;
    if (nativeLayout.current) {
      onCellsLayout(index, true);
    } else if (initiallyMounted) {
      setCellsMounted(true);
    } else {
      release.current = mountBudget.request(index, () => setCellsMounted(true));
    }
    return () => {
      live.current = false;
      release.current?.();
      release.current = null;
      onCellsLayout(index, false);
    };
  }, [index, initiallyMounted, mountBudget, onCellsLayout]);
  const labels = useMemo(
    () =>
      cellsMounted
        ? column.map((cell) =>
            cell
              ? t("learning:performance.heatmap.studiedMinutes", {
                  date: formatter.formatCalendarDate(cell.date),
                  count: cell.count,
                  formattedCount: formatter.formatNumber(cell.count),
                })
              : undefined,
          )
        : [],
    [cellsMounted, column, formatter, t],
  );
  return (
    <View
      {...nativeOnly}
      style={{ width: HEATMAP_CELL_SIZE, marginRight: HEATMAP_CELL_GAP }}
    >
      <Text
        className="text-[9px] text-text-muted mb-1"
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.6}
        style={themedStyles.heatmapMonthLabel}
      >
        {monthLabel || " "}
      </Text>
      <View
        {...nativeOnly}
        key={cellsMounted ? "cells" : "pending"}
        testID={`learning-activity-week-${index}-cells`}
        style={{ width: HEATMAP_CELL_SIZE, height: HEATMAP_GRID_HEIGHT }}
        onLayout={
          cellsMounted
            ? (event) => {
                if (
                  !live.current ||
                  event.nativeEvent.layout.width <= 0 ||
                  event.nativeEvent.layout.height <= 0
                )
                  return;
                nativeLayout.current = true;
                release.current?.();
                onCellsLayout(index, true);
              }
            : undefined
        }
      >
        {cellsMounted &&
          Array.from({ length: 7 }, (_, rowIndex) => {
            const cell = column[rowIndex] ?? null;
            const geometry = {
              width: HEATMAP_CELL_SIZE,
              height: HEATMAP_CELL_SIZE,
              marginBottom: rowIndex < 6 ? HEATMAP_CELL_GAP : 0,
            };
            return cell ? (
              <Pressable
                {...nativeOnly}
                key={cell.date}
                accessibilityRole="button"
                accessibilityLabel={labels[rowIndex]}
                accessibilityState={{ selected: rowIndex === selectedRow }}
                hitSlop={2}
                onPress={() => onSelect(cell.date)}
                style={[
                  themedStyles.heatmapCell,
                  geometry,
                  { backgroundColor: colors[cell.level] },
                  rowIndex === selectedRow
                    ? themedStyles.heatmapCellSelected
                    : null,
                ]}
              />
            ) : (
              <View
                {...nativeOnly}
                key={`empty-${rowIndex}`}
                style={[themedStyles.heatmapCell, geometry]}
              />
            );
          })}
      </View>
    </View>
  );
});

interface HeatmapWeekItem {
  column: Array<ActivityCell | null>;
  monthLabel: string;
  selectedRow: number;
}

// VirtualizedList indexes weeks from the leading edge, but exposes the
// underlying ScrollView's physical offset in native scroll events.
function heatmapOffset({
  contentOffset,
  contentSize,
  layoutMeasurement,
}: NativeScrollEvent) {
  return I18nManager.isRTL
    ? contentSize.width - layoutMeasurement.width - contentOffset.x
    : contentOffset.x;
}

const heatmapWeekAt = (weeks: HeatmapWeekItem[], index: number) => weeks[index];
const heatmapWeekCount = (weeks: HeatmapWeekItem[]) => weeks.length;
const heatmapWeekKey = (_: HeatmapWeekItem, index: number) => String(index);
const heatmapWeekLayout = (
  _: ArrayLike<HeatmapWeekItem> | null | undefined,
  index: number,
) => ({
  length: HEATMAP_WEEK_WIDTH,
  offset: HEATMAP_WEEKDAY_WIDTH + index * HEATMAP_WEEK_WIDTH,
  index,
});

export const LearningActivityHeatmap = memo(function LearningActivityHeatmap({
  dailyData,
  selectedDate,
  onSelectDate,
}: {
  dailyData: DailyStudyEntry[];
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
}) {
  const { formatter, t } = useI18n();
  const { contributionColors } = usePerformanceThemeValues();
  const themedStyles = useThemedStyles(styles);
  const heatmapRef = useRef<VirtualizedList<HeatmapWeekItem> | null>(null);
  // null follows the newest week. Keep a user-chosen history offset even
  // while a wider panel shows the whole year and UIKit clamps it to zero.
  const [historyOffset, setHistoryOffset] = useState<number | null>(null);
  const panning = useRef(false);
  const heatmapWidth = useRef(0);
  const [alignedWidth, setAlignedWidth] = useState(0);
  const [manualPan, setManualPan] = useState(false);
  const [localSelectedDate, setLocalSelectedDate] = useState<string | null>(
    null,
  );
  const selectedActivityDate =
    selectedDate === undefined ? localSelectedDate : selectedDate;
  const selectActivityDate = onSelectDate ?? setLocalSelectedDate;

  const activities = useMemo(() => {
    const totalsByDate = new Map<string, number>();
    for (const entry of dailyData) {
      if (!entry?.date) continue;
      totalsByDate.set(
        entry.date,
        Number.isFinite(entry.total) ? entry.total : 0,
      );
    }

    const todayDate = startOfDay(new Date());
    const startDate = addDays(todayDate, -364);
    const calendarDays: Array<{
      date: string;
      count: number;
      totalSeconds: number;
    }> = [];

    for (let i = 0; i < 365; i += 1) {
      const cursor = addDays(startDate, i);
      const key = toDateKey(cursor);
      const totalSeconds = totalsByDate.get(key) ?? 0;
      calendarDays.push({
        date: key,
        count: toLearningActivityMinutes(totalSeconds),
        totalSeconds,
      });
    }

    const nextScale = buildLearningActivityScale(
      calendarDays.map((day) => day.totalSeconds),
    );

    return calendarDays.map(({ date, count, totalSeconds }) => ({
      date,
      count,
      level: getLearningActivityLevel(totalSeconds, nextScale),
    }));
  }, [dailyData]);
  const selectedActivity = selectedActivityDate
    ? activities.find((activity) => activity.date === selectedActivityDate)
    : undefined;

  const { columns, monthLabels, weekdayLabels } = useMemo(() => {
    const leftPadding = activities.length
      ? parseDateKey(activities[0].date).getDay()
      : 0;
    const padded: Array<ActivityCell | null> = Array.from(
      { length: leftPadding },
      () => null,
    ).concat(activities);
    const columns: Array<Array<ActivityCell | null>> = [];
    for (let index = 0; index < padded.length; index += 7)
      columns.push(padded.slice(index, index + 7));
    let previousMonth = "";
    const monthLabels = columns.map((column) => {
      const firstCell = column.find((item) => item !== null);
      if (!firstCell) return "";
      const month = formatter.formatCalendarDate(firstCell.date, {
        month: "short",
      });
      if (month === previousMonth) return "";
      previousMonth = month;
      return month;
    });
    // A partial month at the beginning of the year may only have one
    // or two columns. Give its first complete neighbour the label space.
    if (monthLabels.slice(1, 4).some(Boolean)) monthLabels[0] = "";
    return {
      columns,
      monthLabels,
      weekdayLabels: [
        "",
        formatter.formatCalendarDate("2023-01-02", { weekday: "short" }),
        "",
        formatter.formatCalendarDate("2023-01-04", { weekday: "short" }),
        "",
        formatter.formatCalendarDate("2023-01-06", { weekday: "short" }),
        "",
      ],
    };
  }, [activities, formatter]);

  const baseWeeks = useMemo(
    () =>
      columns.map((column, index) => ({
        column,
        monthLabel: monthLabels[index],
        selectedRow: -1,
      })),
    [columns, monthLabels],
  );
  const weeks = useMemo(
    () =>
      baseWeeks.map((week) => {
        const selectedRow = week.column.findIndex(
          (cell) => cell?.date === selectedActivityDate,
        );
        // Preserve unchanged items as well as their memoized week contents.
        return selectedRow < 0 ? week : { ...week, selectedRow };
      }),
    [baseWeeks, selectedActivityDate],
  );
  // Align the latest viewport to complete weeks. A month heading spans
  // several columns; do not show the tail of a heading that starts offscreen.
  // A manual scroll restores the ordinary freely clipped history.
  const minimumTail = Math.max(
    HEATMAP_END_PADDING_PX,
    monthLabels[columns.length - 1]
      ? MONTH_LABEL_WIDTH - HEATMAP_WEEK_WIDTH
      : 0,
  );
  const fits =
    alignedWidth >=
    HEATMAP_WEEKDAY_WIDTH + columns.length * HEATMAP_WEEK_WIDTH + minimumTail;
  const align = !fits && alignedWidth > minimumTail;
  const endPadding = align
    ? minimumTail + ((alignedWidth - minimumTail) % HEATMAP_WEEK_WIDTH)
    : minimumTail;
  const firstWeek =
    align && !manualPan && historyOffset === null
      ? columns.length -
        Math.floor((alignedWidth - minimumTail) / HEATMAP_WEEK_WIDTH)
      : 0;
  const [viewportFilled, setViewportFilled] = useState(false);
  const [visibleWeekdayWidth, setVisibleWeekdayWidth] = useState(0);
  const viewport = useRef({
    width: 0,
    offset: null as number | null,
    indices: [] as number[],
    mountedWeeks: new Set<number>(),
    ready: false,
  });
  const mountBudget = useMemo(
    () =>
      createHeatmapMountBudget((index) =>
        viewport.current.indices.includes(index),
      ),
    [],
  );
  const alignViewport = () => {
    const width = viewport.current.width;
    if (
      !width ||
      !heatmapWidth.current ||
      panning.current ||
      (canAnchorViewport && viewportFilled)
    )
      return;
    const max = Math.max(0, heatmapWidth.current - width);
    heatmapRef.current?.scrollToOffset({
      offset: Math.min(historyOffset ?? max, max),
      animated: false,
    });
  };
  const rememberPan = ({
    nativeEvent,
  }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const width = nativeEvent.layoutMeasurement.width;
    const max = nativeEvent.contentSize.width - width;
    // Nonanimated scrollToOffset also emits a momentum end on iOS.
    // Only a real gesture may replace the requested history column.
    if (!panning.current) return;
    panning.current = false;
    if (max > 0 && Math.abs(width - viewport.current.width) < 1) {
      const x = heatmapOffset(nativeEvent);
      setHistoryOffset(x >= max - 1 ? null : Math.max(0, x));
    }
    setManualPan(false);
  };
  const checkViewportFilled = useCallback(() => {
    const current = viewport.current;
    if (current.ready || current.width <= 0) return;
    const offset =
      current.offset ??
      Math.max(
        0,
        HEATMAP_WEEKDAY_WIDTH +
          columns.length * HEATMAP_WEEK_WIDTH +
          endPadding -
          current.width,
      );
    // If the viewport starts in a gap, the preceding week has no visible
    // cells. RN can round that sliver out of viewability until the next swipe.
    const first = Math.max(
      0,
      Math.floor(
        (offset - HEATMAP_WEEKDAY_WIDTH + HEATMAP_CELL_GAP) /
          HEATMAP_WEEK_WIDTH,
      ),
    );
    const last = Math.min(
      columns.length - 1,
      Math.ceil(
        (offset + current.width - HEATMAP_WEEKDAY_WIDTH) / HEATMAP_WEEK_WIDTH,
      ) - 1,
    );
    if (first > last) return;
    for (let index = first; index <= last; index += 1) {
      if (!current.indices.includes(index) || !current.mountedWeeks.has(index))
        return;
    }
    current.ready = true;
    mountBudget.finishWarmup();
    setViewportFilled(true);
  }, [columns.length, endPadding, mountBudget]);
  const onCellsLayout = useCallback(
    (index: number, mounted: boolean) => {
      if (mounted) viewport.current.mountedWeeks.add(index);
      else viewport.current.mountedWeeks.delete(index);
      checkViewportFilled();
    },
    [checkViewportFilled],
  );
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      viewport.current.indices = viewableItems.flatMap(({ index }) =>
        index === null ? [] : [index],
      );
      checkViewportFilled();
    },
    [checkViewportFilled],
  );
  const renderWeek = useCallback(
    ({ item, index }: { item: HeatmapWeekItem; index: number }) => (
      <HeatmapWeek
        {...item}
        monthLabel={index < firstWeek ? "" : item.monthLabel}
        colors={contributionColors}
        onSelect={selectActivityDate}
        index={index}
        initiallyMounted={index >= columns.length - HEATMAP_MOUNT_WEEKS}
        mountBudget={mountBudget}
        onCellsLayout={onCellsLayout}
      />
    ),
    [
      columns.length,
      contributionColors,
      firstWeek,
      mountBudget,
      onCellsLayout,
      selectActivityDate,
    ],
  );
  const weekdayHeader = useMemo(
    () => (
      <View style={{ width: HEATMAP_WEEKDAY_WIDTH }}>
        <Text className="text-[9px] mb-1" numberOfLines={1}>
          {" "}
        </Text>
        <HeatmapWeekdayLabels labels={weekdayLabels} />
        {canAnchorViewport && ReadingAnchor && viewportFilled && !manualPan ? (
          <ReadingAnchor
            horizontal
            returnOffset={historyOffset ?? undefined}
            pointerEvents="none"
            accessible={false}
            style={{ position: "absolute", width: 1, height: 1 }}
          />
        ) : null}
      </View>
    ),
    [weekdayLabels, historyOffset, manualPan, viewportFilled],
  );

  return (
    <View>
      {/* RN's FlatList recreates its internal renderItem wrapper on updates.
          The single-column base list preserves our stable renderer directly. */}
      <StatsChartRevealPlot
        testID="learning-activity-plot"
        ready={viewportFilled}
        maskHeight={HEATMAP_GRID_HEIGHT}
        staticLeftInset={visibleWeekdayWidth}
      >
        <VirtualizedList
          testID="learning-activity-heatmap-content"
          ref={heatmapRef}
          scrollsToTop={false}
          horizontal
          data={weeks}
          getItem={heatmapWeekAt}
          getItemCount={heatmapWeekCount}
          renderItem={renderWeek}
          keyExtractor={heatmapWeekKey}
          getItemLayout={heatmapWeekLayout}
          ListHeaderComponent={weekdayHeader}
          initialScrollIndex={Math.max(0, columns.length - HEATMAP_MOUNT_WEEKS)}
          initialNumToRender={HEATMAP_MOUNT_WEEKS}
          // An end-aligned viewport ends in padding, outside the last item.
          // RN can then collapse the entire render window to a single batch.
          // Keep the cold budget; once revealed, refill a resized year in one pass.
          maxToRenderPerBatch={
            viewportFilled && Platform.OS === "ios"
              ? weeks.length
              : HEATMAP_MOUNT_WEEKS
          }
          // The year is bounded. Retain paid-for weeks on a warm iOS
          // panel rather than discarding them as it temporarily narrows.
          windowSize={viewportFilled && Platform.OS === "ios" ? 7 : 2}
          removeClippedSubviews={false}
          contentContainerStyle={{ paddingEnd: endPadding }}
          style={{ flexGrow: 0 }}
          showsHorizontalScrollIndicator={false}
          onLayout={(event) => {
            const width = event.nativeEvent.layout.width;
            const changed = alignedWidth !== width;
            viewport.current.width = width;
            if (changed && width > 0) {
              setAlignedWidth(width);
              alignViewport();
            }
            checkViewportFilled();
          }}
          onViewableItemsChanged={onViewableItemsChanged}
          onScrollBeginDrag={() => {
            panning.current = true;
            setManualPan(true);
          }}
          onScrollEndDrag={rememberPan}
          onMomentumScrollBegin={() => {
            panning.current = true;
            setManualPan(true);
          }}
          onMomentumScrollEnd={rememberPan}
          onScroll={(event) => {
            const offset = heatmapOffset(event.nativeEvent);
            setVisibleWeekdayWidth(Math.max(0, HEATMAP_WEEKDAY_WIDTH - offset));
            if (viewportFilled) return;
            viewport.current.offset = offset;
            viewport.current.width = event.nativeEvent.layoutMeasurement.width;
            checkViewportFilled();
          }}
          onContentSizeChange={(width, height) => {
            if (width > 0 && height > 0 && width !== heatmapWidth.current) {
              heatmapWidth.current = width;
              alignViewport();
            }
          }}
        />
      </StatsChartRevealPlot>

      {selectedActivity ? (
        <View
          accessibilityLiveRegion="polite"
          style={themedStyles.heatmapSelectionSummary}
        >
          <Text className="text-xs font-mono font-bold text-text-primary">
            {formatter.formatCalendarDate(selectedActivity.date)}
          </Text>
          <Text className="text-xs font-mono font-bold text-text-primary">
            {formatStudyDuration(formatter, selectedActivity.count * 60)}
          </Text>
        </View>
      ) : null}

      <View
        testID="learning-activity-legend-items"
        accessibilityLabel={t("learning:performance.heatmap.intensity")}
        style={themedStyles.heatmapLegendItems}
      >
        <Text className="text-[10px] font-mono text-text-muted">
          {t("learning:performance.heatmap.less")}
        </Text>
        {contributionColors.map((color, level) => (
          <View
            key={`legend-${level}`}
            style={[
              themedStyles.heatmapLegendSwatch,
              { backgroundColor: color },
            ]}
          />
        ))}
        <Text className="text-[10px] font-mono text-text-muted">
          {t("learning:performance.heatmap.more")}
        </Text>
      </View>
    </View>
  );
});

const PodcastRankingRow = memo(function PodcastRankingRow({
  feedId,
  title,
  artworkUri,
  rank,
  seconds,
  percent,
  width,
}: {
  feedId: number;
  title: string;
  artworkUri?: string;
  rank: number;
  seconds: number;
  percent: number;
  width: number;
}) {
  const { formatter, t } = useI18n();
  const { chartColors } = usePerformanceThemeValues();
  const themedStyles = useThemedStyles(styles);
  return (
    <View
      {...nativeOnly}
      style={themedStyles.podcastRankingRow}
      testID={`podcast-ranking-row-${feedId}`}
    >
      <View
        {...nativeOnly}
        style={themedStyles.podcastRankingArtworkShell}
        testID={`podcast-ranking-artwork-${feedId}`}
      >
        <PodcastArtworkImage
          uri={artworkUri}
          fallbackIconSize={22}
          style={themedStyles.podcastRankingArtwork}
        />
        <View
          {...nativeOnly}
          style={themedStyles.podcastRankingBadge}
          testID={`podcast-ranking-badge-${feedId}`}
          accessible
          accessibilityLabel={t("learning:performance.podcast.rank", {
            rank: formatter.formatNumber(rank),
          })}
        >
          <Text className="text-[10px] font-mono font-bold text-text-inverse">
            {formatter.formatNumber(rank)}
          </Text>
        </View>
      </View>

      <View {...nativeOnly} style={themedStyles.podcastRankingBody}>
        <Text numberOfLines={2} style={themedStyles.podcastRankingTitle}>
          {title}
        </Text>
        <View>
          <View {...nativeOnly} style={themedStyles.podcastRankingMetrics}>
            <Text
              className="text-xs font-mono font-bold"
              style={{ color: chartColors.podcast }}
            >
              {formatStudyDuration(formatter, seconds)}
            </Text>
            <Text className="text-[10px] font-mono text-text-muted">
              {t("learning:performance.podcast.percentOfTotal", {
                percent: formatter.formatNumber(percent / 100, {
                  style: "percent",
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                }),
              })}
            </Text>
          </View>
          <View
            {...nativeOnly}
            style={themedStyles.podcastRankingProgressTrack}
          >
            <View
              {...nativeOnly}
              style={[
                themedStyles.podcastRankingProgressFill,
                { width: `${width}%` },
              ]}
            />
          </View>
        </View>
      </View>
    </View>
  );
});

type PodcastRankingRowRenderer = (
  row: React.ReactNode,
  rank: number,
  feedId: number,
) => React.ReactNode;

export const PodcastRanking = memo(function PodcastRanking({
  channels,
  renderRow,
}: {
  channels: PodcastChannelEntry[];
  /** Optional presentation wrapper; receives the final, one-based sorted rank. */
  renderRow?: PodcastRankingRowRenderer;
}) {
  const deferredChannels = useDeferredValue(channels);
  const updating = deferredChannels !== channels;
  return (
    <View>
      <View
        testID="podcast-ranking-content"
        style={updating ? { opacity: 0 } : undefined}
        pointerEvents={updating ? "none" : "auto"}
        accessibilityElementsHidden={updating}
        importantForAccessibility={updating ? "no-hide-descendants" : "auto"}
      >
        <PodcastRankingContent
          channels={deferredChannels}
          renderRow={renderRow}
        />
      </View>
    </View>
  );
});

const PodcastRankingContent = memo(function PodcastRankingContent({
  channels,
  renderRow,
}: {
  channels: PodcastChannelEntry[];
  renderRow?: PodcastRankingRowRenderer;
}) {
  const { formatter, t } = useI18n();
  const { chartColors } = usePerformanceThemeValues();
  const themedStyles = useThemedStyles(styles);
  // Keep the row elements stable while the Stats entrance admits one more row.
  // Already-mounted rows must not rebuild images or reset native animations.
  const { rows, totalSeconds } = useMemo(() => {
    const sorted = [...channels].sort(
      (a, b) => b.total_seconds - a.total_seconds,
    );
    const totalSeconds = sorted.reduce(
      (sum, item) => sum + Math.max(0, item.total_seconds),
      0,
    );
    const maxSeconds = Math.max(...sorted.map((item) => item.total_seconds), 1);
    return {
      totalSeconds,
      rows: sorted.map((channel, index) => {
        const seconds = Math.max(0, channel.total_seconds);
        const width =
          seconds > 0 ? Math.max(Math.sqrt(seconds / maxSeconds) * 100, 3) : 0;
        return {
          feedId: channel.feed_id,
          element: (
            <PodcastRankingRow
              key={channel.feed_id}
              feedId={channel.feed_id}
              title={channel.title}
              artworkUri={
                channel.image_url?.trim()
                  ? resolveAssetUrl(
                      buildPodcastFeedArtworkPath(channel.feed_id),
                    )
                  : undefined
              }
              rank={index + 1}
              seconds={seconds}
              percent={totalSeconds > 0 ? (seconds / totalSeconds) * 100 : 0}
              width={width}
            />
          ),
        };
      }),
    };
  }, [channels]);

  if (rows.length === 0) {
    return (
      <Text className="text-text-muted font-mono text-sm italic">
        {t("learning:performance.podcast.noData")}
      </Text>
    );
  }

  return (
    <View>
      <View style={themedStyles.podcastRankingSummary}>
        <Text
          className="text-xs font-mono font-bold"
          style={{ color: chartColors.podcast }}
        >
          {t("learning:performance.podcast.total", {
            duration: formatStudyDuration(formatter, totalSeconds),
          })}
        </Text>
      </View>

      {rows.map(({ feedId, element }, index) =>
        renderRow ? (
          <Fragment key={feedId}>
            {renderRow(element, index + 1, feedId)}
          </Fragment>
        ) : (
          element
        ),
      )}
    </View>
  );
});

export const MemoryCurveChart = ({
  data,
}: {
  data: MemoryCurveData | undefined;
}) => {
  const { formatter, t } = useI18n();
  const { colors } = useMobileTheme();
  const { chartColors } = usePerformanceThemeValues();
  const [chartWidth, setChartWidth] = useState(0);
  const actual = data?.actual || [];
  const theoretical = data?.ebbinghaus || [];

  const validActual = actual.filter(
    (point) => point.retention !== null,
  ) as Array<{
    day: number;
    retention: number;
  }>;

  if (validActual.length === 0 || theoretical.length === 0) {
    return (
      <Text className="text-text-muted font-mono text-sm italic">
        {t("learning:performance.memory.insufficient")}
      </Text>
    );
  }

  const avgRetention =
    validActual.reduce((sum, point) => sum + point.retention, 0) /
    validActual.length;

  let totalDiff = 0;
  let diffCount = 0;
  for (const point of validActual) {
    const target = theoretical.find((item) => item.day === point.day);
    if (target && typeof target.retention === "number") {
      totalDiff += point.retention - target.retention;
      diffCount += 1;
    }
  }
  const avgDiff = diffCount > 0 ? (totalDiff / diffCount) * 100 : 0;

  const maxDay = Math.max(
    ...actual.map((d) => d.day),
    ...theoretical.map((d) => d.day),
    1,
  );
  const height = 140;
  const padding = 18;
  const width = Math.max(0, chartWidth - padding * 2);

  const getX = (day: number) => (day / maxDay) * width + padding;
  const getY = (retention: number) =>
    height - retention * (height - padding * 2) - padding;

  const buildPath = (points: CurvePoint[]) => {
    const valid = points.filter(
      (p) => typeof p.retention === "number",
    ) as Array<{
      day: number;
      retention: number;
    }>;
    if (valid.length === 0) return "";
    return valid
      .map((point, index) => {
        const cmd = index === 0 ? "M" : "L";
        return `${cmd} ${getX(point.day)} ${getY(point.retention)}`;
      })
      .join(" ");
  };

  const actualPath = buildPath(actual);
  const theoreticalPath = buildPath(theoretical);

  const formattedDifference = formatter.formatNumber(Math.abs(avgDiff) / 100, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  const statusText =
    avgDiff > 3
      ? t("learning:performance.memory.better", {
          percent: formattedDifference,
        })
      : avgDiff < -3
        ? t("learning:performance.memory.below", {
            percent: formattedDifference,
          })
        : t("learning:performance.memory.onTrack");
  const statusColor =
    avgDiff > 3
      ? colors.status.success
      : avgDiff < -3
        ? colors.status.warning
        : colors.text.muted;

  return (
    <View>
      <View className="flex-row items-end justify-between mb-3">
        <View>
          <Text className="text-text-muted text-xs font-mono">
            {t("learning:performance.memory.index")}
          </Text>
          <Text
            className="text-2xl font-bold font-mono"
            style={{ color: chartColors.reading }}
          >
            {formatter.formatNumber(avgRetention, {
              style: "percent",
              maximumFractionDigits: 0,
            })}
          </Text>
        </View>
        <View className="items-end">
          <Text className="text-xs font-mono" style={{ color: statusColor }}>
            {statusText}
          </Text>
          <Text className="text-[10px] font-mono text-text-muted">
            {t("learning:performance.memory.wordsAnalyzed", {
              count: data?.total_words_analyzed || 0,
              formattedCount: formatter.formatNumber(
                data?.total_words_analyzed || 0,
              ),
            })}
          </Text>
        </View>
      </View>

      <View
        className="h-[170px] items-center justify-center"
        onLayout={({ nativeEvent }) => setChartWidth(nativeEvent.layout.width)}
      >
        <Svg width="100%" height={height} opacity={width > 0 ? 1 : 0}>
          <Path
            d={theoreticalPath}
            stroke={chartColors.podcast}
            strokeWidth="1.8"
            strokeDasharray="6,4"
            fill="none"
          />
          <Path
            d={actualPath}
            stroke={chartColors.reading}
            strokeWidth="2.6"
            fill="none"
          />
          {validActual.map((point, index) => (
            <Circle
              key={`dot-${index}-${point.day}`}
              cx={getX(point.day)}
              cy={getY(point.retention)}
              r="3"
              fill={chartColors.reading}
              stroke={colors.text.inverse}
              strokeWidth="1"
            />
          ))}
        </Svg>
        <View className="flex-row justify-between w-full px-4 mt-2">
          <Text className="text-text-muted text-[10px] font-mono">
            {t("learning:performance.memory.today")}
          </Text>
          <Text className="text-text-muted text-[10px] font-mono">
            {t("learning:performance.memory.day", {
              day: formatter.formatNumber(maxDay),
            })}
          </Text>
        </View>
      </View>

      <View className="flex-row items-center justify-between mt-2">
        <View className="flex-row items-center gap-4">
          <View className="flex-row items-center gap-1.5">
            <View
              className="w-4 h-0.5 rounded-full"
              style={{ backgroundColor: chartColors.reading }}
            />
            <Text className="text-[10px] font-mono text-text-muted">
              {t("learning:performance.memory.actual")}
            </Text>
          </View>
          <View className="flex-row items-center gap-1.5">
            <View
              className="w-4 h-0.5 rounded-full"
              style={{ backgroundColor: chartColors.podcast }}
            />
            <Text className="text-[10px] font-mono text-text-muted">
              {t("learning:performance.memory.theoretical")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
};
