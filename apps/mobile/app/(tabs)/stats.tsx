import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  usePerformanceStats,
  formatDuration,
  formatWordCount,
  getPerformanceWindowDays,
  getPerformanceWindowLabel,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { apiGet } from "@lumoralingo/api";
import {
  AlertTriangle,
  BarChart2,
  BookOpen,
  Brain,
  Clock,
  Download,
  FileText,
  Lightbulb,
  Radio,
  RefreshCw,
  Target,
} from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "expo-router";
import { Circle, Path, Svg } from "react-native-svg";
import {
  cacheDirectory,
  EncodingType,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { trackScreenView } from "../../src/utils/analyticsTracker";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";

interface CurvePoint {
  day: number;
  retention: number | null;
}

interface MemoryCurveData {
  actual: CurvePoint[];
  ebbinghaus: CurvePoint[];
  total_words_analyzed: number;
}

interface DailyStudyEntry {
  date: string;
  label?: string;
  period_start?: string;
  period_end?: string;
  total: number;
  reading: number;
  visual_reading?: number;
  sentence_study: number;
  voice: number;
  review?: number;
  podcast?: number;
}

interface PodcastChannelEntry {
  feed_id: number;
  title: string;
  image_url?: string | null;
  total_seconds: number;
  total_minutes: number;
}

interface StudyTimeDetailData {
  daily: DailyStudyEntry[];
  podcast_channels: PodcastChannelEntry[];
}

interface ActivityCell {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

const CHART_COLORS = {
  reading: "#0072b2",
  review: "#e69f00",
  sentence: "#009e73",
  voice: "#cc79a7",
  podcast: "#56b4e9",
  visual: "#7c3aed",
};

const CONTRIBUTION_COLORS = [
  "#ebedf0",
  "#9be9a8",
  "#40c463",
  "#30a14e",
  "#216e39",
];

const styles = StyleSheet.create({
  surfaceStrong: {
    backgroundColor: "rgba(249, 250, 251, 0.96)",
    borderWidth: 1,
    borderColor: "#e8ebf0",
  },
  sectionSurface: {
    backgroundColor: "rgba(249, 250, 251, 0.95)",
    borderWidth: 1,
    borderColor: "#e8ebf0",
  },
  cardShadow: {
    shadowColor: "#1b1f24",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  sectionTopGlow: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    height: 3,
    backgroundColor: "rgba(59, 130, 246, 0.16)",
  },
  sectionIconChip: {
    backgroundColor: "rgba(59, 130, 246, 0.10)",
    borderWidth: 1,
    borderColor: "rgba(59, 130, 246, 0.20)",
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  headerBadge: {
    backgroundColor: "rgba(59, 130, 246, 0.10)",
    borderWidth: 1,
    borderColor: "rgba(59, 130, 246, 0.20)",
  },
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

const formatSeconds = (seconds: number): string => {
  const safeSeconds = Math.max(0, Math.round(seconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
};

const getContributionLevel = (totalSeconds: number): 0 | 1 | 2 | 3 | 4 => {
  const minutes = Math.max(0, Math.round(totalSeconds / 60));
  if (minutes <= 0) return 0;
  if (minutes <= 14) return 1;
  if (minutes <= 44) return 2;
  if (minutes <= 89) return 3;
  return 4;
};

const buildLearningTrendsCsv = (dailyData: DailyStudyEntry[]): string => {
  const headers = [
    "Period",
    "Total (min)",
    "Reading (min)",
    "Visual Reading (min)",
    "Sentence (min)",
    "Voice (min)",
    "Review (min)",
    "Podcast (min)",
  ];
  const rows = dailyData.map((d) => [
    d.label || d.date,
    Math.round(d.total / 60),
    Math.round(d.reading / 60),
    Math.round((d.visual_reading || 0) / 60),
    Math.round(d.sentence_study / 60),
    Math.round(d.voice / 60),
    Math.round((d.review || 0) / 60),
    Math.round((d.podcast || 0) / 60),
  ]);

  return [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
};

const SectionCard = ({
  title,
  icon,
  action,
  children,
}: {
  title: string;
  icon: any;
  action?: any;
  children: any;
}) => (
  <View
    className="relative overflow-hidden rounded-2xl mb-6"
    style={[styles.sectionSurface, styles.cardShadow]}
  >
    <View style={styles.sectionTopGlow} />
    <View className="p-4">
      <View className="flex-row items-center justify-between gap-3 mb-4">
        <View className="flex-row items-center flex-1 min-w-0 gap-3">
          <View style={styles.sectionIconChip}>{icon}</View>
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

const DailyTrendChart = ({ dailyData }: { dailyData: DailyStudyEntry[] }) => {
  const scrollRef = useRef<ScrollView | null>(null);
  const [activeBarIndex, setActiveBarIndex] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  const sortedData = useMemo(
    () => [...dailyData].sort((a, b) => a.date.localeCompare(b.date)),
    [dailyData],
  );

  useEffect(() => {
    if (sortedData.length === 0) {
      setActiveBarIndex(null);
      return;
    }
    setActiveBarIndex((prev) => {
      if (prev === null) return sortedData.length - 1;
      return prev >= sortedData.length ? sortedData.length - 1 : prev;
    });
  }, [sortedData]);

  if (sortedData.length === 0) {
    return (
      <Text className="text-text-muted font-mono text-sm italic">
        &gt;&gt; NO_DATA_AVAILABLE
      </Text>
    );
  }

  const maxTotal = Math.max(...sortedData.map((d) => Number(d.total || 0)), 1);
  const barGap = 3;
  const minBarWidth = 8;
  const viewportWidth = Math.max(
    220,
    containerWidth > 0
      ? containerWidth - 32
      : Dimensions.get("window").width - 120,
  );
  const desiredBarWidth =
    (viewportWidth - barGap * (sortedData.length - 1)) / sortedData.length;
  const useScrollableLayout = desiredBarWidth < minBarWidth;
  const barWidth = useScrollableLayout ? minBarWidth : desiredBarWidth;
  const contentWidth = useScrollableLayout
    ? sortedData.length * barWidth + (sortedData.length - 1) * barGap + 4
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
        <Text className="absolute left-0 top-0 text-[10px] font-mono text-text-muted">
          {Math.round(maxTotal / 60)}m
        </Text>
        <Text className="absolute left-0 bottom-0 text-[10px] font-mono text-text-muted">
          0m
        </Text>

        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          className="pb-1"
          onContentSizeChange={() => {
            if (useScrollableLayout) {
              scrollRef.current?.scrollToEnd({ animated: false });
            } else {
              scrollRef.current?.scrollTo({ x: 0, animated: false });
            }
          }}
        >
          <View
            className="relative h-40 border-l border-b border-border-default flex-row items-end px-2"
            style={{ width: contentWidth }}
          >
            {sortedData.map((d, idx) => {
              const safeTotal = d.total > 0 ? d.total : 1;
              const barHeight =
                d.total > 0 ? Math.max((d.total / maxTotal) * 100, 2) : 0;
              const active = activeBarIndex === idx;

              return (
                <TouchableOpacity
                  key={`${d.date}-${idx}`}
                  onPress={() => setActiveBarIndex(idx)}
                  activeOpacity={0.85}
                  className="items-center justify-end"
                  style={{
                    height: "100%",
                    width: barWidth,
                    marginRight: idx === sortedData.length - 1 ? 0 : barGap,
                  }}
                  accessibilityLabel={`View study details for ${d.label || d.date}`}
                >
                  <View
                    className="w-full overflow-hidden rounded-t-sm"
                    style={{
                      height: `${barHeight}%`,
                      borderWidth: 1,
                      borderColor: active ? "#2563eb" : "transparent",
                    }}
                  >
                    <View
                      style={{
                        height: `${(d.reading / safeTotal) * 100}%`,
                        backgroundColor: CHART_COLORS.reading,
                      }}
                    />
                    <View
                      style={{
                        height: `${(d.sentence_study / safeTotal) * 100}%`,
                        backgroundColor: CHART_COLORS.sentence,
                      }}
                    />
                    <View
                      style={{
                        height: `${((d.visual_reading || 0) / safeTotal) * 100}%`,
                        backgroundColor: CHART_COLORS.visual,
                      }}
                    />
                    <View
                      style={{
                        height: `${(d.voice / safeTotal) * 100}%`,
                        backgroundColor: CHART_COLORS.voice,
                      }}
                    />
                    <View
                      style={{
                        height: `${((d.review || 0) / safeTotal) * 100}%`,
                        backgroundColor: CHART_COLORS.review,
                      }}
                    />
                    <View
                      style={{
                        height: `${((d.podcast || 0) / safeTotal) * 100}%`,
                        backgroundColor: CHART_COLORS.podcast,
                      }}
                    />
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
              {activeDay.label || activeDay.date}
            </Text>
            <Text className="text-text-primary text-xs font-mono font-bold">
              TOTAL {Math.round(activeDay.total / 60)}m
            </Text>
          </View>
          <View className="flex-row flex-wrap justify-between">
            <View className="w-[48%] flex-row items-center justify-between mb-1">
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.reading }}
              >
                Reading
              </Text>
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.reading }}
              >
                {Math.round(activeDay.reading / 60)}m
              </Text>
            </View>
            <View className="w-[48%] flex-row items-center justify-between mb-1">
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.sentence }}
              >
                Sentence
              </Text>
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.sentence }}
              >
                {Math.round(activeDay.sentence_study / 60)}m
              </Text>
            </View>
            <View className="w-[48%] flex-row items-center justify-between mb-1">
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.voice }}
              >
                Voice
              </Text>
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.voice }}
              >
                {Math.round(activeDay.voice / 60)}m
              </Text>
            </View>
            <View className="w-[48%] flex-row items-center justify-between mb-1">
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.visual }}
              >
                Visual
              </Text>
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.visual }}
              >
                {Math.round((activeDay.visual_reading || 0) / 60)}m
              </Text>
            </View>
            <View className="w-[48%] flex-row items-center justify-between mb-1">
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.review }}
              >
                Review
              </Text>
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.review }}
              >
                {Math.round((activeDay.review || 0) / 60)}m
              </Text>
            </View>
            <View className="w-[48%] flex-row items-center justify-between mb-1">
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.podcast }}
              >
                Podcast
              </Text>
              <Text
                className="text-[11px]"
                style={{ color: CHART_COLORS.podcast }}
              >
                {Math.round((activeDay.podcast || 0) / 60)}m
              </Text>
            </View>
          </View>
        </View>
      ) : null}

      <View className="mt-3 flex-row flex-wrap gap-3">
        {[
          { label: "Reading", color: CHART_COLORS.reading },
          { label: "Sentence", color: CHART_COLORS.sentence },
          { label: "Visual", color: CHART_COLORS.visual },
          { label: "Voice", color: CHART_COLORS.voice },
          { label: "Review", color: CHART_COLORS.review },
          { label: "Podcast", color: CHART_COLORS.podcast },
        ].map((legend) => (
          <View key={legend.label} className="flex-row items-center gap-1.5">
            <View
              className="w-3 h-3 rounded-sm"
              style={{ backgroundColor: legend.color }}
            />
            <Text className="text-text-muted text-[10px] font-mono uppercase tracking-wide">
              {legend.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
};

const LearningActivityHeatmap = ({
  dailyData,
}: {
  dailyData: DailyStudyEntry[];
}) => {
  const heatmapRef = useRef<ScrollView | null>(null);
  const [selectedCell, setSelectedCell] = useState<ActivityCell | null>(null);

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
    const result: ActivityCell[] = [];

    for (let i = 0; i < 365; i += 1) {
      const cursor = addDays(startDate, i);
      const key = toDateKey(cursor);
      const totalSeconds = totalsByDate.get(key) ?? 0;
      result.push({
        date: key,
        count: Math.max(0, Math.round(totalSeconds / 60)),
        level: getContributionLevel(totalSeconds),
      });
    }

    return result;
  }, [dailyData]);

  useEffect(() => {
    if (activities.length === 0) {
      setSelectedCell(null);
      return;
    }
    setSelectedCell((prev) => prev ?? activities[activities.length - 1]);
  }, [activities]);

  if (activities.length === 0) {
    return (
      <Text className="text-text-muted font-mono text-sm italic">
        &gt;&gt; NO_DATA_AVAILABLE
      </Text>
    );
  }

  const weekStart = 0;
  const firstDate = parseDateKey(activities[0].date);
  const leftPadding = (firstDate.getDay() - weekStart + 7) % 7;
  const padded: Array<ActivityCell | null> = Array.from(
    { length: leftPadding },
    () => null,
  ).concat(activities);
  const weekColumns = Math.ceil(padded.length / 7);
  const columns: Array<Array<ActivityCell | null>> = [];
  for (let col = 0; col < weekColumns; col += 1) {
    columns.push(padded.slice(col * 7, col * 7 + 7));
  }

  const monthNames = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  let previousMonth = -1;
  const monthLabels = columns.map((column) => {
    const firstCell = column.find((item) => item !== null) as
      | ActivityCell
      | undefined;
    if (!firstCell) return "";
    const month = parseDateKey(firstCell.date).getMonth();
    if (month !== previousMonth) {
      previousMonth = month;
      return monthNames[month] || "";
    }
    return "";
  });

  const blockSize = 11;
  const blockGap = 3;
  const weekdayLabels = ["", "Mon", "", "Wed", "", "Fri", ""];

  return (
    <View>
      <ScrollView
        ref={heatmapRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        onContentSizeChange={() => {
          heatmapRef.current?.scrollToEnd({ animated: false });
        }}
      >
        <View>
          <View className="flex-row mb-1" style={{ paddingLeft: 26 }}>
            {monthLabels.map((label, index) => (
              <View
                key={`month-${index}`}
                style={{ width: blockSize, marginRight: blockGap }}
              >
                <Text className="text-[9px] text-text-muted">{label}</Text>
              </View>
            ))}
          </View>

          <View className="flex-row">
            <View style={{ width: 22, marginRight: 4 }}>
              {weekdayLabels.map((label, index) => (
                <View
                  key={`weekday-${index}`}
                  style={{
                    height: blockSize,
                    marginBottom: index < 6 ? blockGap : 0,
                  }}
                >
                  <Text className="text-[9px] text-text-muted">{label}</Text>
                </View>
              ))}
            </View>

            <View className="flex-row">
              {columns.map((column, columnIndex) => (
                <View
                  key={`col-${columnIndex}`}
                  style={{ marginRight: blockGap }}
                >
                  {Array.from({ length: 7 }).map((_, rowIndex) => {
                    const cell = column[rowIndex] ?? null;
                    const bgColor = cell
                      ? CONTRIBUTION_COLORS[cell.level]
                      : "transparent";

                    return cell ? (
                      <TouchableOpacity
                        key={`${columnIndex}-${rowIndex}-${cell.date}`}
                        onPress={() => setSelectedCell(cell)}
                        style={{
                          width: blockSize,
                          height: blockSize,
                          marginBottom: rowIndex < 6 ? blockGap : 0,
                          borderRadius: 2,
                          backgroundColor: bgColor,
                          borderWidth: selectedCell?.date === cell.date ? 1 : 0,
                          borderColor:
                            selectedCell?.date === cell.date
                              ? "#1b1f24"
                              : "transparent",
                        }}
                      />
                    ) : (
                      <View
                        key={`${columnIndex}-${rowIndex}-empty`}
                        style={{
                          width: blockSize,
                          height: blockSize,
                          marginBottom: rowIndex < 6 ? blockGap : 0,
                          borderRadius: 2,
                        }}
                      />
                    );
                  })}
                </View>
              ))}
            </View>
          </View>
        </View>
      </ScrollView>

      {selectedCell ? (
        <View
          className="mt-3 flex-row items-center justify-between rounded-xl border border-border-default bg-bg-elevated px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary text-xs font-mono font-bold tracking-wide">
            {selectedCell.date}
          </Text>
          <Text className="text-text-muted text-xs font-mono">
            {selectedCell.count} min
          </Text>
        </View>
      ) : null}

      <View className="mt-3 flex-row items-center justify-end gap-2">
        <Text className="text-[10px] font-mono text-text-muted">Less</Text>
        {CONTRIBUTION_COLORS.map((color, idx) => (
          <View
            key={`legend-${idx}`}
            className="w-3 h-3 rounded-sm"
            style={{ backgroundColor: color }}
          />
        ))}
        <Text className="text-[10px] font-mono text-text-muted">More</Text>
      </View>
    </View>
  );
};

const PodcastRanking = ({ channels }: { channels: PodcastChannelEntry[] }) => {
  const sorted = [...channels].sort(
    (a, b) => b.total_seconds - a.total_seconds,
  );

  if (sorted.length === 0) {
    return (
      <Text className="text-text-muted font-mono text-sm italic">
        &gt;&gt; NO_PODCAST_LISTENING_DATA
      </Text>
    );
  }

  const totalSeconds = sorted.reduce(
    (sum, item) => sum + Math.max(0, item.total_seconds),
    0,
  );
  const maxSeconds = Math.max(...sorted.map((item) => item.total_seconds), 1);

  const rankTone = (index: number) => {
    if (index === 0) return { bg: "#fdf6e3", border: "#e69f00" };
    if (index === 1) return { bg: "#e6f4fd", border: "#56b4e9" };
    if (index === 2) return { bg: "#e8f5f1", border: "#0072b2" };
    return { bg: "#f3f4f6", border: "#d1d5db" };
  };

  return (
    <View>
      <View
        className="flex-row items-center justify-between rounded-xl border border-border-default bg-bg-elevated px-3 py-2.5 mb-3"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="text-[11px] font-mono uppercase tracking-[0.18em] text-text-muted">
          Top Channels
        </Text>
        <Text
          className="text-xs font-mono font-bold"
          style={{ color: CHART_COLORS.podcast }}
        >
          {formatSeconds(totalSeconds)} total
        </Text>
      </View>

      {sorted.map((channel, index) => {
        const width =
          channel.total_seconds > 0
            ? Math.max((channel.total_seconds / maxSeconds) * 100, 8)
            : 0;
        const percent =
          totalSeconds > 0 ? (channel.total_seconds / totalSeconds) * 100 : 0;
        const tone = rankTone(index);

        return (
          <View
            key={`${channel.feed_id}-${index}`}
            className="rounded-2xl border border-border-default bg-bg-surface px-3.5 py-3 mb-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <View className="flex-row items-center justify-between mb-2.5">
              <View className="flex-row items-center flex-1 mr-2">
                <View
                  className="w-6 h-6 rounded-full border items-center justify-center mr-2.5"
                  style={{ backgroundColor: tone.bg, borderColor: tone.border }}
                >
                  <Text className="text-[10px] font-mono font-bold text-text-primary">
                    {index + 1}
                  </Text>
                </View>

                <View
                  className="w-10 h-10 rounded-lg border border-border-default bg-bg-elevated overflow-hidden items-center justify-center mr-2.5"
                  style={nativeWindFallbacks.borderDefault}
                >
                  {channel.image_url ? (
                    <Image
                      source={{ uri: channel.image_url }}
                      className="w-full h-full"
                      resizeMode="cover"
                    />
                  ) : (
                    <Radio size={16} color="#6b7280" />
                  )}
                </View>

                <Text
                  className="text-text-primary text-sm font-semibold flex-1"
                  numberOfLines={1}
                >
                  {channel.title}
                </Text>
              </View>

              <View className="items-end">
                <Text
                  className="text-xs font-mono font-bold"
                  style={{ color: CHART_COLORS.podcast }}
                >
                  {formatSeconds(channel.total_seconds)}
                </Text>
                <Text className="text-[10px] font-mono text-text-muted">
                  {percent.toFixed(1)}%
                </Text>
              </View>
            </View>

            <View className="h-1.5 rounded-full bg-bg-elevated overflow-hidden">
              <View
                className="h-full rounded-full"
                style={{
                  width: `${width}%`,
                  backgroundColor: CHART_COLORS.podcast,
                }}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
};

const MemoryCurveChart = ({ data }: { data: MemoryCurveData | undefined }) => {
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
        &gt;&gt; INSUFFICIENT_DATA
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

  const statusText =
    avgDiff > 3
      ? `+${Math.abs(avgDiff).toFixed(0)}% better`
      : avgDiff < -3
        ? `${Math.abs(avgDiff).toFixed(0)}% below`
        : "on track";
  const statusColor =
    avgDiff > 3 ? "#166534" : avgDiff < -3 ? "#b26a00" : "#6b7280";

  return (
    <View>
      <View className="flex-row items-end justify-between mb-3">
        <View>
          <Text className="text-text-muted text-xs font-mono">
            Memory Index
          </Text>
          <Text
            className="text-2xl font-bold font-mono"
            style={{ color: CHART_COLORS.reading }}
          >
            {Math.round(avgRetention * 100)}%
          </Text>
        </View>
        <View className="items-end">
          <Text className="text-xs font-mono" style={{ color: statusColor }}>
            {statusText}
          </Text>
          <Text className="text-[10px] font-mono text-text-muted">
            {data?.total_words_analyzed || 0} words analyzed
          </Text>
        </View>
      </View>

      <View className="h-[170px] items-center justify-center">
        <Svg width={width + 36} height={height}>
          <Path
            d={theoreticalPath}
            stroke={CHART_COLORS.podcast}
            strokeWidth="1.8"
            strokeDasharray="6,4"
            fill="none"
          />
          <Path
            d={actualPath}
            stroke={CHART_COLORS.reading}
            strokeWidth="2.6"
            fill="none"
          />
          {validActual.map((point, index) => (
            <Circle
              key={`dot-${index}-${point.day}`}
              cx={getX(point.day)}
              cy={getY(point.retention)}
              r="3"
              fill={CHART_COLORS.reading}
              stroke="#ffffff"
              strokeWidth="1"
            />
          ))}
        </Svg>
        <View className="flex-row justify-between w-full px-4 mt-2">
          <Text className="text-text-muted text-[10px] font-mono">Today</Text>
          <Text className="text-text-muted text-[10px] font-mono">
            Day {maxDay}
          </Text>
        </View>
      </View>

      <View className="flex-row items-center justify-between mt-2">
        <View className="flex-row items-center gap-4">
          <View className="flex-row items-center gap-1.5">
            <View
              className="w-4 h-0.5 rounded-full"
              style={{ backgroundColor: CHART_COLORS.reading }}
            />
            <Text className="text-[10px] font-mono text-text-muted">
              Actual
            </Text>
          </View>
          <View className="flex-row items-center gap-1.5">
            <View
              className="w-4 h-0.5 rounded-full"
              style={{ backgroundColor: CHART_COLORS.podcast }}
            />
            <Text className="text-[10px] font-mono text-text-muted">
              Theoretical
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
};

export default function StatsScreen() {
  const router = useRouter();
  const [granularity, setGranularity] =
    useState<PerformanceGranularity>("day");
  const days = getPerformanceWindowDays(granularity);
  const windowLabel = getPerformanceWindowLabel(granularity);
  const { stats, profile, isLoading, refetch } = usePerformanceStats(
    days,
    granularity,
  );
  const [studyTimeDetail, setStudyTimeDetail] =
    useState<StudyTimeDetailData | null>(null);
  const [yearlyStudyDetail, setYearlyStudyDetail] =
    useState<StudyTimeDetailData | null>(null);
  const [exportingTrends, setExportingTrends] = useState(false);

  const userTimezone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    [],
  );

  const fetchStudyDetails = async (
    windowDays: number,
    selectedGranularity: PerformanceGranularity,
  ) => {
    try {
      const [detail, yearly] = await Promise.all([
        apiGet(
          `/api/performance/study-time?days=${windowDays}&granularity=${selectedGranularity}&tz=${encodeURIComponent(userTimezone)}`,
        ),
        apiGet(
          `/api/performance/study-time?days=365&granularity=day&tz=${encodeURIComponent(userTimezone)}`,
        ),
      ]);

      const normalizedDetail = detail as Partial<StudyTimeDetailData>;
      const normalizedYearly = yearly as Partial<StudyTimeDetailData>;

      setStudyTimeDetail({
        daily: Array.isArray(normalizedDetail.daily)
          ? normalizedDetail.daily
          : [],
        podcast_channels: Array.isArray(normalizedDetail.podcast_channels)
          ? normalizedDetail.podcast_channels
          : [],
      });
      setYearlyStudyDetail({
        daily: Array.isArray(normalizedYearly.daily)
          ? normalizedYearly.daily
          : [],
        podcast_channels: Array.isArray(normalizedYearly.podcast_channels)
          ? normalizedYearly.podcast_channels
          : [],
      });
    } catch (error) {
      console.error("Failed to load study-time details:", error);
      setStudyTimeDetail({ daily: [], podcast_channels: [] });
      setYearlyStudyDetail({ daily: [], podcast_channels: [] });
    }
  };

  useEffect(() => {
    trackScreenView("stats", { window_days: days, granularity });
  }, [days, granularity]);

  useEffect(() => {
    void fetchStudyDetails(days, granularity);
  }, [days, granularity, userTimezone]);

  if (isLoading || !stats) {
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        className="flex-1 bg-bg-base"
        style={surfaceStyles.page}
      >
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color="#1b1f24" />
          <Text className="text-accent-primary text-xs font-bold tracking-[0.25em] mt-4">
            ANALYZING METRICS...
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const { study_time, reading_stats, memory_curve } = stats;
  const dayData = studyTimeDetail?.daily || [];
  const yearlyDayData = yearlyStudyDetail?.daily || [];
  const podcastChannels = studyTimeDetail?.podcast_channels || [];

  const handleExportLearningTrends = async () => {
    setExportingTrends(true);
    try {
      const csv = buildLearningTrendsCsv(dayData);
      const today = new Date().toISOString().split("T")[0];
      const fileUri = `${cacheDirectory || ""}learning-trends-${granularity}-${today}.csv`;

      await writeAsStringAsync(fileUri, csv, { encoding: EncodingType.UTF8 });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: "text/csv",
          dialogTitle: "Export Learning Trends",
        });
      } else {
        Alert.alert("Exported", `CSV saved to ${fileUri}`);
      }
    } catch (error: any) {
      Alert.alert("Export failed", error?.message || "Unknown error");
    } finally {
      setExportingTrends(false);
    }
  };

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-bg-base"
      style={surfaceStyles.page}
    >
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        <View className="mb-8">
          <View className="flex-row items-center gap-2 mb-2">
            <View className="px-2 py-0.5 rounded" style={styles.headerBadge}>
              <Text className="text-accent-primary text-[10px] font-bold uppercase tracking-widest">
                Analytics
              </Text>
            </View>
          </View>
          <Text className="text-text-primary text-4xl font-serif font-bold tracking-tight">
            Performance
          </Text>

          <View className="mt-4 flex-row items-center justify-between">
            <View
              className="flex-row rounded-xl bg-bg-elevated p-1"
              style={styles.surfaceStrong}
            >
              {PERFORMANCE_GRANULARITY_OPTIONS.map((option) => (
                <TouchableOpacity
                  key={option.value}
                  onPress={() => setGranularity(option.value)}
                  className={`px-4 py-2 rounded-lg ${granularity === option.value ? "bg-accent-primary" : "bg-transparent"}`}
                >
                  <Text
                    className={`text-xs font-mono font-bold ${granularity === option.value ? "text-text-inverse" : "text-text-muted"}`}
                  >
                    {option.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity
              className="w-9 h-9 rounded-lg bg-bg-surface border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => {
                void Promise.all([
                  refetch(),
                  fetchStudyDetails(days, granularity),
                ]);
              }}
            >
              <RefreshCw size={15} color="#6b7280" />
            </TouchableOpacity>
          </View>

          <View className="mt-3 flex-row gap-3">
            <TouchableOpacity onPress={() => router.push("/performance/debug")}>
              <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                Algo
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push("/performance/memory-debug")}
            >
              <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                Curve
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push("/performance/analytics-debug")}
            >
              <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                Events
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View testID="stats-kpi-strip" className="flex-row gap-2 mb-6">
          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <Clock size={16} color="#1b1f24" className="mb-1.5 opacity-70" />
            <Text
              numberOfLines={1}
              className="text-sm font-mono font-bold leading-tight text-text-primary"
            >
              {formatDuration(study_time?.total_minutes || 0)}
            </Text>
            <Text
              numberOfLines={1}
              className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
            >
              Total Time
            </Text>
            <Text
              numberOfLines={1}
              className="text-[8px] uppercase tracking-wide mt-1"
              style={{ color: "rgba(0, 114, 178, 0.8)" }}
            >
              Last {windowLabel}
            </Text>
          </View>

          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <BookOpen
              size={16}
              color={CHART_COLORS.podcast}
              className="mb-1.5 opacity-80"
            />
            <Text
              numberOfLines={1}
              className="text-sm font-mono font-bold leading-tight text-text-primary"
            >
              {formatWordCount(reading_stats?.total_words || 0)}
            </Text>
            <Text
              numberOfLines={1}
              className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
            >
              Words Read
            </Text>
          </View>

          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <FileText
              size={16}
              color={CHART_COLORS.sentence}
              className="mb-1.5 opacity-80"
            />
            <Text
              numberOfLines={1}
              className="text-sm font-mono font-bold leading-tight text-text-primary"
            >
              {reading_stats?.articles_count || 0}
            </Text>
            <Text
              numberOfLines={1}
              className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
            >
              Articles
            </Text>
          </View>

          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <Target
              size={16}
              color={CHART_COLORS.review}
              className="mb-1.5 opacity-80"
            />
            <Text
              numberOfLines={1}
              className="text-sm font-mono font-bold leading-tight text-text-primary"
            >
              {profile ? Math.round((profile.clear_rate || 0) * 100) : 0}%
            </Text>
            <Text
              numberOfLines={1}
              className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
            >
              Clear Rate
            </Text>
          </View>
        </View>

        <SectionCard
          title="Learning Trends"
          icon={<BarChart2 size={16} color={CHART_COLORS.reading} />}
          action={
            <TouchableOpacity
              testID="stats-learning-trends-export"
              onPress={handleExportLearningTrends}
              disabled={exportingTrends}
              className="flex-row items-center gap-1.5 rounded-lg border border-border-default bg-bg-elevated px-3 py-1.5"
              style={nativeWindFallbacks.borderDefault}
              accessibilityLabel="Export Learning Trends"
            >
              <Download size={14} color="#6b7280" />
              <Text className="text-xs font-mono text-text-muted">
                {exportingTrends ? "Exporting" : "Export"}
              </Text>
            </TouchableOpacity>
          }
        >
          <DailyTrendChart dailyData={dayData} />
        </SectionCard>

        <SectionCard
          title="Learning Activity"
          icon={<BarChart2 size={16} color={CHART_COLORS.reading} />}
        >
          <LearningActivityHeatmap dailyData={yearlyDayData} />
        </SectionCard>

        <SectionCard
          title="Podcast Listening Ranking"
          icon={<BarChart2 size={16} color={CHART_COLORS.reading} />}
        >
          <PodcastRanking channels={podcastChannels} />
        </SectionCard>

        {profile && profile.unclear_count > 0 ? (
          <SectionCard
            title="Problem Distribution"
            icon={<AlertTriangle size={16} color={CHART_COLORS.review} />}
          >
            <View>
              {[
                {
                  label: "Vocabulary",
                  count: profile.vocab_gap_count,
                  color: CHART_COLORS.reading,
                },
                {
                  label: "Grammar",
                  count: profile.grammar_gap_count,
                  color: CHART_COLORS.voice,
                },
                {
                  label: "Meaning",
                  count: profile.meaning_gap_count || 0,
                  color: CHART_COLORS.review,
                },
                {
                  label: "Collocation",
                  count: profile.collocation_gap_count,
                  color: CHART_COLORS.podcast,
                },
              ].map((item, index) => (
                <View
                  key={`${item.label}-${index}`}
                  className="flex-row items-center mb-3"
                >
                  <Text className="w-24 text-xs font-mono uppercase tracking-widest text-text-muted">
                    {item.label}
                  </Text>
                  <View className="relative h-2 flex-1 overflow-hidden rounded-full bg-bg-elevated mr-3">
                    <View
                      className="absolute inset-y-0 left-0 rounded-full"
                      style={{
                        width: `${Math.min((item.count / profile.unclear_count) * 100, 100)}%`,
                        backgroundColor: item.color,
                      }}
                    />
                  </View>
                  <Text
                    className="w-8 text-right text-xs font-mono font-bold"
                    style={{ color: item.color }}
                  >
                    {item.count}
                  </Text>
                </View>
              ))}
            </View>

            <View
              className="mt-3 pt-3 border-t border-border-default flex-row justify-between"
              style={nativeWindFallbacks.borderTopDefault}
            >
              <Text className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
                Total: {profile.total_sentences_studied} sentences
              </Text>
              <Text className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
                {profile.clear_count} cleared / {profile.unclear_count} needs
                work
              </Text>
            </View>
          </SectionCard>
        ) : null}

        <SectionCard
          title="Memory Curve"
          icon={<Brain size={16} color={CHART_COLORS.reading} />}
        >
          <MemoryCurveChart
            data={memory_curve as MemoryCurveData | undefined}
          />
        </SectionCard>

        {profile?.insights && profile.insights.length > 0 ? (
          <SectionCard
            title="Insights"
            icon={<Lightbulb size={16} color={CHART_COLORS.review} />}
          >
            {profile.insights.map((insight: string, index: number) => (
              <Text
                key={`${index}-${insight.slice(0, 12)}`}
                className="text-text-secondary text-sm mb-2 font-serif leading-relaxed"
              >
                • {insight}
              </Text>
            ))}
          </SectionCard>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
