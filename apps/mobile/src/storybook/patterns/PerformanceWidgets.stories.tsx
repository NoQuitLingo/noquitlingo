import type React from "react";
import { ScrollView, View } from "react-native";
import { BarChart2, Brain } from "lucide-react-native";

import {
  DailyTrendChart,
  LearningActivityHeatmap,
  MemoryCurveChart,
  PodcastRanking,
  SectionCard,
  usePerformanceThemeValues,
  type DailyStudyEntry,
  type MemoryCurveData,
  type PodcastChannelEntry,
} from "../../features/performance/components/PerformanceWidgets";
import { PerformanceRefreshNotice } from "../../features/performance/components/PerformanceRefreshNotice";
import { StatsLoadingSkeleton } from "../../features/performance/components/StatsLoadingSkeleton";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Performance/Widgets",
};

const noop = () => {};

export default meta;

const toDateKey = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const daysAgo = (offset: number): string => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - offset);
  return toDateKey(date);
};

const dailyTrendData: DailyStudyEntry[] = Array.from({ length: 14 }).map(
  (_, index) => {
    const reverseIndex = 13 - index;
    const reading = (8 + (index % 4) * 5) * 60;
    const sentenceStudy = (5 + (index % 3) * 4) * 60;
    const voice = (index % 5) * 2 * 60;
    const review = (index % 2) * 6 * 60;
    const podcastNormal = (index % 4) * 4 * 60;
    const podcastIntensive = (index % 3) * 3 * 60;
    const podcast = podcastNormal + podcastIntensive;
    const visualReading = (index % 3) * 3 * 60;
    const youtube = (index % 5) * 3 * 60;

    return {
      date: daysAgo(reverseIndex),
      label: reverseIndex === 0 ? "Today" : `${reverseIndex}d ago`,
      total:
        reading +
        sentenceStudy +
        voice +
        review +
        podcast +
        visualReading +
        youtube,
      reading,
      visual_reading: visualReading,
      youtube,
      sentence_study: sentenceStudy,
      voice,
      review,
      podcast,
      podcast_normal: podcastNormal,
      podcast_intensive: podcastIntensive,
    };
  },
);

const heatmapData: DailyStudyEntry[] = [
  1, 2, 4, 7, 9, 13, 18, 24, 31, 45, 60, 88, 120, 180, 240, 300,
].map((offset, index) => {
  const total = [5, 18, 36, 72, 110][index % 5] * 60;
  return {
    date: daysAgo(offset),
    total,
    reading: total * 0.25,
    visual_reading: total * 0.1,
    youtube: total * 0.1,
    sentence_study: total * 0.22,
    voice: total * 0.08,
    review: total * 0.1,
    podcast_normal: total * 0.1,
    podcast_intensive: total * 0.05,
    podcast: total * 0.15,
  };
});

const podcastChannels: PodcastChannelEntry[] = [
  {
    feed_id: 1,
    title: "Slow News Lab",
    total_seconds: 9120,
    total_minutes: 152,
  },
  {
    feed_id: 2,
    title: "Grammar in Context",
    total_seconds: 5280,
    total_minutes: 88,
  },
  {
    feed_id: 3,
    title: "Daily Story Review",
    total_seconds: 2640,
    total_minutes: 44,
  },
];

const strongMemoryCurve: MemoryCurveData = {
  total_words_analyzed: 128,
  actual: [
    { day: 0, retention: 1 },
    { day: 1, retention: 0.84 },
    { day: 3, retention: 0.74 },
    { day: 7, retention: 0.68 },
    { day: 14, retention: 0.62 },
    { day: 30, retention: 0.55 },
  ],
  ebbinghaus: [
    { day: 0, retention: 1 },
    { day: 1, retention: 0.72 },
    { day: 3, retention: 0.58 },
    { day: 7, retention: 0.45 },
    { day: 14, retention: 0.34 },
    { day: 30, retention: 0.22 },
  ],
};

const weakMemoryCurve: MemoryCurveData = {
  total_words_analyzed: 64,
  actual: [
    { day: 0, retention: 1 },
    { day: 1, retention: 0.6 },
    { day: 3, retention: 0.42 },
    { day: 7, retention: 0.3 },
    { day: 14, retention: 0.22 },
  ],
  ebbinghaus: [
    { day: 0, retention: 1 },
    { day: 1, retention: 0.72 },
    { day: 3, retention: 0.58 },
    { day: 7, retention: 0.45 },
    { day: 14, retention: 0.34 },
  ],
};

const StoryScroll = ({ children }: { children: React.ReactNode }) => {
  const { surfaces } = useMobileTheme();
  return (
    <ScrollView className="flex-1 bg-surface-canvas p-4" style={surfaces.page}>
      <View className="pb-8">{children}</View>
    </ScrollView>
  );
};

function StoryIcon({
  Icon,
  tone = "reading",
}: {
  Icon: typeof BarChart2;
  tone?: "reading" | "review";
}) {
  const { chartColors } = usePerformanceThemeValues();
  return <Icon size={16} color={chartColors[tone]} />;
}

export const DailyTrendPopulated = {
  render: () => (
    <StoryScroll>
      <SectionCard
        title="Learning Trends"
        icon={<StoryIcon Icon={BarChart2} />}
      >
        <DailyTrendChart dailyData={dailyTrendData} />
      </SectionCard>
    </StoryScroll>
  ),
};

export const DailyTrendLegendToggles = {
  render: () => (
    <StoryScroll>
      <SectionCard
        title="Learning Trends"
        icon={<StoryIcon Icon={BarChart2} />}
      >
        <DailyTrendChart dailyData={dailyTrendData} />
      </SectionCard>
    </StoryScroll>
  ),
};

export const DailyTrendEmpty = {
  render: () => (
    <StoryScroll>
      <SectionCard
        title="Learning Trends"
        icon={<StoryIcon Icon={BarChart2} />}
      >
        <DailyTrendChart dailyData={[]} />
      </SectionCard>
    </StoryScroll>
  ),
};

export const HeatmapMixed = {
  render: () => (
    <StoryScroll>
      <SectionCard
        title="Learning Activity"
        icon={<StoryIcon Icon={BarChart2} />}
      >
        <LearningActivityHeatmap dailyData={heatmapData} />
      </SectionCard>
    </StoryScroll>
  ),
};

export const PodcastRankingStory = {
  name: "Podcast Ranking",
  render: () => (
    <StoryScroll>
      <SectionCard
        title="Podcast Listening Ranking"
        icon={<StoryIcon Icon={BarChart2} />}
      >
        <PodcastRanking channels={podcastChannels} />
      </SectionCard>
    </StoryScroll>
  ),
};

export const MemoryCurveStates = {
  render: () => (
    <StoryScroll>
      <SectionCard
        title="Memory Curve: Ahead"
        icon={<StoryIcon Icon={Brain} />}
      >
        <MemoryCurveChart data={strongMemoryCurve} />
      </SectionCard>
      <SectionCard
        title="Memory Curve: Needs Review"
        icon={<StoryIcon Icon={Brain} tone="review" />}
      >
        <MemoryCurveChart data={weakMemoryCurve} />
      </SectionCard>
      <SectionCard
        title="Memory Curve: Empty"
        icon={<StoryIcon Icon={Brain} />}
      >
        <MemoryCurveChart data={undefined} />
      </SectionCard>
    </StoryScroll>
  ),
};

export const LoadingAndCacheNotices = {
  render: () => (
    <StoryScroll>
      <StatsLoadingSkeleton />
      <View className="mt-6">
        <PerformanceRefreshNotice
          kind="summary"
          showingSavedData
          onRetry={noop}
        />
        <PerformanceRefreshNotice
          kind="details"
          showingSavedData={false}
          onRetry={noop}
        />
      </View>
    </StoryScroll>
  ),
};

export const LoadingAndCacheNoticesDark = {
  ...LoadingAndCacheNotices,
  parameters: { theme: "dark" },
};
