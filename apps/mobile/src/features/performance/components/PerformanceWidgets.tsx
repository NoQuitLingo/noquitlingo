import {
  memo,
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Dimensions,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  VirtualizedList,
} from "react-native";
import { buildPodcastFeedArtworkPath } from "@lumoralingo/api";
import { type LocaleFormatter, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Circle, Path, Svg } from "react-native-svg";
import {
  buildLearningActivityScale,
  getLearningActivityLevel,
  toLearningActivityMinutes,
  type LearningActivityLevel,
} from "@lumoralingo/shared";

import { PodcastArtworkImage } from "../../podcast/PodcastArtworkImage";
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

const DAILY_TREND_SIDE_PADDING_PX = 8;
const DAILY_TREND_END_PADDING_PX = 2;
const HEATMAP_END_PADDING_PX = 20;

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
      minWidth: 28,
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
    heatmapLegend: {
      alignItems: "flex-end",
      gap: 6,
      marginTop: 12,
    },
    heatmapLegendItems: {
      alignItems: "center",
      alignSelf: "flex-end",
      flexDirection: "row",
      flexWrap: "nowrap",
      gap: 4,
      justifyContent: "flex-end",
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
      justifyContent: "space-between",
      paddingBottom: 9,
      paddingHorizontal: 6,
    },
    podcastRankingRow: {
      ...STYLE_PODCAST_EPISODE_LIST_ROW,
      alignItems: "flex-start",
      flexDirection: "row",
      minHeight: 96,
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
): string =>
  formatter.formatDuration(Math.max(0, seconds), {
    maxUnits: 2,
    unitDisplay: "narrow",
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
        labelKey: "learning:performance.series.podcastIntensive",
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
            <Text
              numberOfLines={1}
              className="text-text-primary text-lg font-serif font-bold tracking-tight"
            >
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

const StudySeriesLegendItem = memo(function StudySeriesLegendItem({
  seriesKey,
  labelKey,
  color,
  hidden,
  onToggle,
}: {
  seriesKey: StudyTimeSeriesKey;
  labelKey: MessageKey;
  color: string;
  hidden: boolean;
  onToggle: (key: StudyTimeSeriesKey) => void;
}) {
  const { t } = useI18n();
  return (
    <TouchableOpacity
      className="flex-row items-center gap-1.5"
      onPress={() => onToggle(seriesKey)}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityLabel={t(
        hidden
          ? "learning:performance.chart.showSeries"
          : "learning:performance.chart.hideSeries",
        { series: t(labelKey) },
      )}
      accessibilityState={{ selected: hidden }}
      style={{ opacity: hidden ? 0.45 : 1 }}
    >
      <View className="w-3 h-3 rounded-sm" style={{ backgroundColor: color }} />
      <Text className="text-text-muted text-[10px] font-mono uppercase tracking-wide">
        {t(labelKey)}
      </Text>
    </TouchableOpacity>
  );
});

export const DailyTrendChart = memo(function DailyTrendChart({
  dailyData,
  rangeKey,
}: {
  dailyData: DailyStudyEntry[];
  /** Reset range-specific interaction without recreating the native chart. */
  rangeKey?: string;
}) {
  const { formatter, t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const { studyTimeSeries } = usePerformanceThemeValues();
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
  const [containerWidth, setContainerWidth] = useState(0);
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
  const toggleSeries = useCallback((key: StudyTimeSeriesKey) => {
    setInteraction((current) => {
      const next = new Set(current.hiddenSeries);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return { ...current, hiddenSeries: next };
    });
  }, []);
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
  // Resolve the default during render so the details panel is present on the
  // first data commit instead of changing the card height in a later effect.
  const activeBarIndex =
    sortedData.length === 0
      ? null
      : selectedBarIndex === null || selectedBarIndex >= sortedData.length
        ? sortedData.length - 1
        : selectedBarIndex;

  if (sortedData.length === 0) {
    return (
      <Text className="text-text-muted font-mono text-sm italic">
        {t("learning:performance.chart.noData")}
      </Text>
    );
  }

  const maxTotal = Math.max(...sortedData.map((d) => Number(d.total || 0)), 1);
  const barGap = 3;
  const minBarWidth = 8;
  const chartHorizontalInset =
    DAILY_TREND_SIDE_PADDING_PX * 2 + DAILY_TREND_END_PADDING_PX;
  const viewportWidth = Math.max(
    220,
    containerWidth > 0
      ? containerWidth - 32
      : Dimensions.get("window").width - 120,
  );
  const desiredBarWidth =
    (viewportWidth - chartHorizontalInset - barGap * (sortedData.length - 1)) /
    sortedData.length;
  const useScrollableLayout = desiredBarWidth < minBarWidth;
  const barWidth = useScrollableLayout ? minBarWidth : desiredBarWidth;
  const contentWidth = useScrollableLayout
    ? sortedData.length * barWidth +
      (sortedData.length - 1) * barGap +
      chartHorizontalInset
    : viewportWidth;
  const activeDay =
    activeBarIndex !== null && activeBarIndex < sortedData.length
      ? sortedData[activeBarIndex]
      : null;

  return (
    <View>
      <View
        className="relative pl-8"
        onLayout={(event) => {
          setContainerWidth(event.nativeEvent.layout.width);
        }}
      >
        <Text className="mb-1 text-[10px] font-mono text-text-muted">
          {formatStudyDuration(formatter, maxTotal)}
        </Text>
        <Text className="absolute left-0 bottom-0 text-[10px] font-mono text-text-muted">
          {formatStudyDuration(formatter, 0)}
        </Text>

        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          className="pb-1"
          onScrollBeginDrag={() => {
            initialAlignmentRef.current.userOwned = true;
          }}
          onContentSizeChange={(width, height) => {
            const alignment = initialAlignmentRef.current;
            const extent = `${width}:${height}:${useScrollableLayout}`;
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
            if (useScrollableLayout) {
              scrollRef.current?.scrollToEnd({ animated: false });
            } else {
              scrollRef.current?.scrollTo({ x: 0, animated: false });
            }
          }}
        >
          <View
            className="relative h-40 border-l border-b border-border-default flex-row items-end"
            style={{
              width: contentWidth,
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
                <TouchableOpacity
                  key={d.date}
                  onPress={() =>
                    setInteraction((current) => ({
                      ...current,
                      selectedBarIndex: idx,
                    }))
                  }
                  activeOpacity={0.85}
                  className="items-center justify-end"
                  style={{
                    height: "100%",
                    width: barWidth,
                    marginRight: idx === sortedData.length - 1 ? 0 : barGap,
                  }}
                  accessibilityLabel={t(
                    "learning:performance.chart.viewDetails",
                    { period: formatStudyPeriod(formatter, d) },
                  )}
                >
                  <View
                    testID="daily-trend-segment-stack"
                    className="w-full overflow-hidden rounded-t-sm"
                    style={{
                      height: `${barHeight}%`,
                      justifyContent: "flex-end",
                      borderWidth: 1,
                      borderColor: active ? colors.status.info : "transparent",
                    }}
                  >
                    {studyTimeSeries.map((series) => (
                      <View
                        key={series.key}
                        testID={`daily-trend-segment-${series.key}`}
                        style={{
                          height: hiddenSeries.has(series.key)
                            ? "0%"
                            : `${(series.getSeconds(d) / safeTotal) * 100}%`,
                          backgroundColor: series.color,
                        }}
                      />
                    ))}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>
      </View>

      {activeDay ? (
        <View
          className="mt-3 border-t border-border-subtle pt-3"
          style={nativeWindFallbacks.borderTopSubtle}
        >
          <View className="mb-2 flex-row items-center justify-between">
            <Text className="text-text-primary text-xs font-mono font-bold tracking-wider">
              {formatStudyPeriod(formatter, activeDay)}
            </Text>
            <Text className="text-text-primary text-xs font-mono font-bold">
              {t("learning:performance.chart.total", {
                duration: formatStudyDuration(formatter, activeDay.total),
              })}
            </Text>
          </View>
          <View className="flex-row flex-wrap justify-between">
            {studyTimeSeries
              .filter((series) => !hiddenSeries.has(series.key))
              .map((series) => (
                <View
                  key={series.key}
                  className="w-[48%] flex-row items-center justify-between mb-1"
                >
                  <Text className="text-[11px]" style={{ color: series.color }}>
                    {t(series.labelKey)}
                  </Text>
                  <Text className="text-[11px]" style={{ color: series.color }}>
                    {formatStudyDuration(
                      formatter,
                      series.getSeconds(activeDay),
                    )}
                  </Text>
                </View>
              ))}
          </View>
        </View>
      ) : null}

      <View className="mt-3 flex-row flex-wrap gap-3">
        {studyTimeSeries.map((legend) => (
          <StudySeriesLegendItem
            key={legend.key}
            seriesKey={legend.key}
            labelKey={legend.labelKey}
            color={legend.color}
            hidden={hiddenSeries.has(legend.key)}
            onToggle={toggleSeries}
          />
        ))}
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
          style={{ height: 11, marginBottom: index < 6 ? 3 : 0 }}
        >
          <Text className="text-[9px] text-text-muted">{label}</Text>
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
}: {
  column: Array<ActivityCell | null>;
  selectedRow: number;
  colors: string[];
  monthLabel: string;
  onSelect: (date: string) => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const { formatter, t } = useI18n();
  const labels = useMemo(
    () =>
      column.map((cell) =>
        cell
          ? t("learning:performance.heatmap.studiedMinutes", {
              date: formatter.formatCalendarDate(cell.date),
              count: cell.count,
              formattedCount: formatter.formatNumber(cell.count),
            })
          : undefined,
      ),
    [column, formatter, t],
  );
  return (
    <View style={{ width: 11, marginRight: 3 }}>
      <Text
        className="text-[9px] text-text-muted mb-1"
        numberOfLines={1}
        style={themedStyles.heatmapMonthLabel}
      >
        {monthLabel || " "}
      </Text>
      {Array.from({ length: 7 }, (_, rowIndex) => {
        const cell = column[rowIndex] ?? null;
        const geometry = {
          width: 11,
          height: 11,
          marginBottom: rowIndex < 6 ? 3 : 0,
        };
        return cell ? (
          <Pressable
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
            key={`empty-${rowIndex}`}
            style={[themedStyles.heatmapCell, geometry]}
          />
        );
      })}
    </View>
  );
});

interface HeatmapWeekItem {
  column: Array<ActivityCell | null>;
  monthLabel: string;
  selectedRow: number;
}

const heatmapWeekAt = (weeks: HeatmapWeekItem[], index: number) => weeks[index];
const heatmapWeekCount = (weeks: HeatmapWeekItem[]) => weeks.length;
const heatmapWeekKey = (_: HeatmapWeekItem, index: number) => String(index);
const heatmapWeekLayout = (
  _: ArrayLike<HeatmapWeekItem> | null | undefined,
  index: number,
) => ({ length: 14, offset: 26 + index * 14, index });

export const LearningActivityHeatmap = memo(function LearningActivityHeatmap({
  dailyData,
}: {
  dailyData: DailyStudyEntry[];
}) {
  const { formatter, t } = useI18n();
  const { contributionColors } = usePerformanceThemeValues();
  const themedStyles = useThemedStyles(styles);
  const heatmapRef = useRef<VirtualizedList<HeatmapWeekItem> | null>(null);
  const alignedToEndRef = useRef(false);
  const [selectedActivityDate, setSelectedActivityDate] = useState<
    string | null
  >(null);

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
    let previousMonth = -1;
    const monthLabels = columns.map((column) => {
      const firstCell = column.find((item) => item !== null);
      if (!firstCell) return "";
      const month = parseDateKey(firstCell.date).getMonth();
      if (month === previousMonth) return "";
      previousMonth = month;
      return formatter.formatCalendarDate(firstCell.date, { month: "short" });
    });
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
  const renderWeek = useCallback(
    ({ item }: { item: HeatmapWeekItem }) => (
      <HeatmapWeek
        {...item}
        colors={contributionColors}
        onSelect={setSelectedActivityDate}
      />
    ),
    [contributionColors],
  );
  const weekdayHeader = useMemo(
    () => (
      <View style={{ width: 26 }}>
        <Text className="text-[9px] mb-1" numberOfLines={1}>
          {" "}
        </Text>
        <HeatmapWeekdayLabels labels={weekdayLabels} />
      </View>
    ),
    [weekdayLabels],
  );

  return (
    <View>
      {/* RN's FlatList recreates its internal renderItem wrapper on updates.
          The single-column base list preserves our stable renderer directly. */}
      <VirtualizedList
        testID="learning-activity-heatmap-content"
        ref={heatmapRef}
        horizontal
        data={weeks}
        getItem={heatmapWeekAt}
        getItemCount={heatmapWeekCount}
        renderItem={renderWeek}
        keyExtractor={heatmapWeekKey}
        getItemLayout={heatmapWeekLayout}
        ListHeaderComponent={weekdayHeader}
        initialScrollIndex={Math.max(0, columns.length - 4)}
        initialNumToRender={4}
        maxToRenderPerBatch={4}
        windowSize={2}
        removeClippedSubviews={false}
        contentContainerStyle={{ paddingRight: HEATMAP_END_PADDING_PX }}
        style={{ flexGrow: 0 }}
        showsHorizontalScrollIndicator={false}
        onContentSizeChange={(width, height) => {
          if (!alignedToEndRef.current && width > 0 && height > 0) {
            alignedToEndRef.current = true;
            // VirtualizedList.scrollToEnd omits content-container padding in its
            // estimated offset. Let native scrolling clamp the measured extent
            // so the latest date retains the right-end inset.
            heatmapRef.current?.scrollToOffset({
              offset: width,
              animated: false,
            });
          }
        }}
      />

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

      <View style={themedStyles.heatmapLegend}>
        <Text className="text-[10px] font-mono text-text-muted">
          {t("learning:performance.heatmap.comparedActiveDays")}
        </Text>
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
      style={themedStyles.podcastRankingRow}
      testID={`podcast-ranking-row-${feedId}`}
    >
      <View
        style={themedStyles.podcastRankingArtworkShell}
        testID={`podcast-ranking-artwork-${feedId}`}
      >
        <PodcastArtworkImage
          uri={artworkUri}
          fallbackIconSize={22}
          style={themedStyles.podcastRankingArtwork}
        />
        <View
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

      <View style={themedStyles.podcastRankingBody}>
        <Text numberOfLines={2} style={themedStyles.podcastRankingTitle}>
          {title}
        </Text>
        <View>
          <View style={themedStyles.podcastRankingMetrics}>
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
          <View style={themedStyles.podcastRankingProgressTrack}>
            <View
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

export const PodcastRanking = memo(function PodcastRanking({
  channels,
}: {
  channels: PodcastChannelEntry[];
}) {
  const { t } = useI18n();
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
        <PodcastRankingContent channels={deferredChannels} />
      </View>
      {updating ? (
        <Text
          testID="podcast-ranking-updating"
          className="p-4 text-text-muted"
          style={StyleSheet.absoluteFill}
        >
          {t("common:status.loading")}
        </Text>
      ) : null}
    </View>
  );
});

const PodcastRankingContent = memo(function PodcastRankingContent({
  channels,
}: {
  channels: PodcastChannelEntry[];
}) {
  const { formatter, t } = useI18n();
  const { chartColors } = usePerformanceThemeValues();
  const themedStyles = useThemedStyles(styles);
  const sorted = [...channels].sort(
    (a, b) => b.total_seconds - a.total_seconds,
  );

  if (sorted.length === 0) {
    return (
      <Text className="text-text-muted font-mono text-sm italic">
        {t("learning:performance.podcast.noData")}
      </Text>
    );
  }

  const totalSeconds = sorted.reduce(
    (sum, item) => sum + Math.max(0, item.total_seconds),
    0,
  );
  const maxSeconds = Math.max(...sorted.map((item) => item.total_seconds), 1);

  return (
    <View>
      <View style={themedStyles.podcastRankingSummary}>
        <Text className="text-[11px] font-mono uppercase tracking-[0.18em] text-text-muted">
          {t("learning:performance.podcast.topChannels")}
        </Text>
        <Text
          className="text-xs font-mono font-bold"
          style={{ color: chartColors.podcast }}
        >
          {t("learning:performance.podcast.total", {
            duration: formatStudyDuration(formatter, totalSeconds),
          })}
        </Text>
      </View>

      {sorted.map((channel, index) => {
        const artworkUri = channel.image_url?.trim()
          ? resolveAssetUrl(buildPodcastFeedArtworkPath(channel.feed_id))
          : undefined;
        const channelSeconds = Math.max(0, channel.total_seconds);
        const relativeSeconds = channelSeconds / maxSeconds;
        const width =
          channelSeconds > 0
            ? Math.max(Math.sqrt(relativeSeconds) * 100, 3)
            : 0;
        const percent =
          totalSeconds > 0 ? (channelSeconds / totalSeconds) * 100 : 0;

        return (
          <PodcastRankingRow
            key={channel.feed_id}
            feedId={channel.feed_id}
            title={channel.title}
            artworkUri={artworkUri}
            rank={index + 1}
            seconds={channelSeconds}
            percent={percent}
            width={width}
          />
        );
      })}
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
  const width = Dimensions.get("window").width - 80;
  const height = 140;
  const padding = 18;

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

      <View className="h-[170px] items-center justify-center">
        <Svg width={width + 36} height={height}>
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
