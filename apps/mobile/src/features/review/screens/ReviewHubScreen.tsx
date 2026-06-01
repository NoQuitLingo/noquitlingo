import { contentReviewApi, reviewApi } from "@lumoralingo/api";
import { useRouter } from "expo-router";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Brain,
  Clock3,
  Headphones,
  Settings,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SafeScreen } from "../../../components/ui/SafeScreen";
import { SurfaceCard } from "../../../components/ui/SurfaceCard";
import { mobileRoutes } from "../../../navigation/routes";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens } from "../../../styles/tokens";
import { trackScreenView } from "../../../utils/analyticsTracker";

type ReviewModeId = "sentence" | "reading" | "podcast";

type SentencePreviewItem = {
  id: number | string;
  sentence_text: string;
};

type ContentReviewHubItem = {
  id: number | string;
  title: string;
  subtitle?: string | null;
  content_scope_id: string;
  next_due_at?: string | null;
};

type ReviewHubData = {
  sentence: {
    dueCount: number;
    items: SentencePreviewItem[];
  };
  reading: {
    dueCount: number;
    totalCount: number;
    items: ContentReviewHubItem[];
  };
  podcast: {
    dueCount: number;
    totalCount: number;
    items: ContentReviewHubItem[];
  };
};

export type ReviewModeCardData = {
  id: ReviewModeId;
  title: string;
  shortTitle: string;
  description: string;
  dueCount: number;
  queueMeta: string;
  queueMetaCompact: string;
  details: string[];
  startLabel: string;
  secondaryLabel: string;
  secondaryText: string;
  icon: typeof Brain;
  onStart: () => void;
  onSecondary: () => void;
};

const EMPTY_DATA: ReviewHubData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: { dueCount: 0, totalCount: 0, items: [] },
};

const ICON_COLOR = colorTokens.text.secondary;

const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

const formatDueLabel = (count: number) =>
  count > 0 ? `${count} due now` : "Nothing due now";

const formatDueCompactLabel = (count: number) =>
  count > 0 ? `${count} due` : "0 due";

const estimateReviewTime = (mode: ReviewModeId, dueCount: number) => {
  if (dueCount <= 0) return "Anytime";
  if (mode === "sentence") return `~${Math.max(5, Math.ceil(dueCount / 7))} min`;
  if (mode === "reading") return `~${Math.max(10, Math.round(dueCount * 0.38))} min`;
  return `~${Math.max(8, dueCount * 8)} min`;
};

export default function ReviewHubScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<ReviewHubData>(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    trackScreenView("review_hub");
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sentence, reading, podcast] = await Promise.all([
        reviewApi.getQueue(4) as Promise<{
          count?: number;
          items?: SentencePreviewItem[];
        }>,
        contentReviewApi.getQueue<ContentReviewHubItem>("reading", 20),
        contentReviewApi.getQueue<ContentReviewHubItem>("podcast", 20),
      ]);

      setData({
        sentence: {
          dueCount: sentence.count || 0,
          items: sentence.items || [],
        },
        reading: {
          dueCount: reading.due_count || 0,
          totalCount: reading.total_count || 0,
          items: reading.items || [],
        },
        podcast: {
          dueCount: podcast.due_count || 0,
          totalCount: podcast.total_count || 0,
          items: podcast.items || [],
        },
      });
    } catch (err) {
      console.error("Failed to load mobile review hub", err);
      setError("Review queues could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openSentenceReview = useCallback(() => {
    router.push(mobileRoutes.reviewQueue() as never);
  }, [router]);

  const openSettings = useCallback(() => {
    router.push(mobileRoutes.tabSettings() as never);
  }, [router]);

  const openReadingReview = useCallback(
    (item?: ContentReviewHubItem) => {
      if (!item) {
        router.push(mobileRoutes.readingIndex() as never);
        return;
      }

      const query = new URLSearchParams({
        review_item_id: String(item.id),
        review_mode: "content_review",
      });
      router.push(
        `/reading/${encodeURIComponent(item.content_scope_id)}?${query.toString()}` as never,
      );
    },
    [router],
  );

  const openPodcastReview = useCallback(
    (item?: ContentReviewHubItem) => {
      if (!item) {
        router.push(mobileRoutes.podcastRoot() as never);
        return;
      }
      router.push(`/review/podcast/${encodeURIComponent(String(item.id))}` as never);
    },
    [router],
  );

  const modeCards = useMemo<ReviewModeCardData[]>(() => {
    const firstReadingItem = data.reading.items[0];
    const firstPodcastItem = data.podcast.items[0];

    return [
      {
        id: "sentence",
        title: "Sentence Review",
        shortTitle: "Sentence",
        description: "Practice due sentences with quick recall drills.",
        dueCount: data.sentence.dueCount,
        queueMeta: pluralize(data.sentence.dueCount, "ready item"),
        queueMetaCompact: `${data.sentence.dueCount} ready`,
        details: [
          `${estimateReviewTime("sentence", data.sentence.dueCount)} estimated`,
          "Flashcard recall",
        ],
        startLabel: "Start sentence review",
        secondaryLabel: "View queue",
        secondaryText: "Fast recall drills",
        icon: Brain,
        onStart: openSentenceReview,
        onSecondary: openSentenceReview,
      },
      {
        id: "reading",
        title: "Article Review",
        shortTitle: "Article",
        description:
          "Revisit articles, highlights, vocabulary, and main ideas in context.",
        dueCount: data.reading.dueCount,
        queueMeta: pluralize(data.reading.totalCount, "enrolled article"),
        queueMetaCompact: `${data.reading.totalCount} enrolled`,
        details: [
          `${estimateReviewTime("reading", data.reading.dueCount)} estimated`,
          pluralize(data.reading.totalCount, "enrolled article"),
        ],
        startLabel: "Start article review",
        secondaryLabel: "Browse articles",
        secondaryText: "Reading + comprehension",
        icon: BookOpen,
        onStart: () => openReadingReview(firstReadingItem),
        onSecondary: () => openReadingReview(),
      },
      {
        id: "podcast",
        title: "Podcast Review",
        shortTitle: "Podcast",
        description:
          "Replay audio segments, review transcripts, and practice listening recall.",
        dueCount: data.podcast.dueCount,
        queueMeta: pluralize(data.podcast.totalCount, "enrolled episode"),
        queueMetaCompact: `${data.podcast.totalCount} enrolled`,
        details: [
          `${estimateReviewTime("podcast", data.podcast.dueCount)} estimated`,
          pluralize(data.podcast.totalCount, "enrolled episode"),
        ],
        startLabel: "Start podcast review",
        secondaryLabel: "Browse podcasts",
        secondaryText: "Listening + transcript",
        icon: Headphones,
        onStart: () => openPodcastReview(firstPodcastItem),
        onSecondary: () => openPodcastReview(),
      },
    ];
  }, [data, openPodcastReview, openReadingReview, openSentenceReview]);

  const totalDue = modeCards.reduce((sum, mode) => sum + mode.dueCount, 0);
  const readyModeCount = modeCards.filter((mode) => mode.dueCount > 0).length;
  const readySummary =
    totalDue > 0
      ? `You have ${pluralize(totalDue, "item")} ready across ${pluralize(readyModeCount, "review mode")}.`
      : "No review queue is due right now.";
  const scrollBottomPadding = Math.max(insets.bottom + 112, 128);

  return (
    <SafeScreen>
      <ScrollView
        className="flex-1"
        contentContainerStyle={[
          reviewHubStyles.scrollContent,
          { paddingBottom: scrollBottomPadding },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <SurfaceCard variant="glass" className="rounded-[32px] p-4">
          <View className="flex-row items-center justify-between gap-3">
            <Text className="text-sm font-bold text-action-primary-bg">Review</Text>
            <Pressable
              className="rounded-full border border-border-default bg-surface-canvas px-3 py-2 flex-row items-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={openSettings}
            >
              <Settings size={14} color={ICON_COLOR} />
              <Text className="ml-1.5 text-xs font-bold text-text-secondary">
                Review settings
              </Text>
            </Pressable>
          </View>

          <Text className="mt-3 text-2xl font-bold tracking-tight text-text-primary">
            Choose a review mode
          </Text>
          <Text className="mt-2 text-sm leading-5 text-text-secondary">
            Continue your learning queue. {readySummary}
          </Text>

          <View
            className="mt-4 border-t border-border-default pt-4"
            style={nativeWindFallbacks.borderTopDefault}
          >
            <View className="mb-2 flex-row items-center justify-between">
              <Text className="text-sm font-bold text-text-primary">
                Queue overview
              </Text>
              <Text className="text-xs text-text-muted">Due now by type</Text>
            </View>
            <View
              className="overflow-hidden rounded-2xl border border-border-default bg-surface-canvas"
              style={nativeWindFallbacks.borderDefault}
            >
              <View className="flex-row">
                {modeCards.map((mode, index) => (
                  <Pressable
                    key={mode.id}
                    className="min-w-0 flex-1 px-2 py-2"
                    style={
                      index < modeCards.length - 1
                        ? reviewHubStyles.queueDivider
                        : undefined
                    }
                    onPress={mode.onStart}
                  >
                    <Text
                      className="text-center text-[11px] font-bold text-text-primary"
                      numberOfLines={1}
                    >
                      {mode.shortTitle}
                    </Text>
                    <Text className="mt-1 text-center text-[11px] font-semibold text-text-secondary">
                      {formatDueCompactLabel(mode.dueCount)}
                    </Text>
                    <Text
                      className="mt-0.5 text-center text-[10px] text-text-muted"
                      numberOfLines={1}
                    >
                      {mode.queueMetaCompact}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </View>
        </SurfaceCard>

        {error ? (
          <View
            className="mt-4 rounded-3xl border border-border-default bg-surface-card p-4 flex-row gap-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <AlertTriangle size={18} color={colorTokens.status.warning} />
            <Text className="flex-1 text-sm text-text-secondary">{error}</Text>
          </View>
        ) : null}

        {loading ? (
          <View className="items-center justify-center py-12">
            <ActivityIndicator size="large" color={colorTokens.text.primary} />
            <Text className="text-text-muted text-xs uppercase tracking-widest mt-3">
              Loading queues
            </Text>
          </View>
        ) : (
          <View className="mt-4 gap-4">
            {modeCards.map((mode) => (
              <ReviewModeCard key={mode.id} mode={mode} />
            ))}
          </View>
        )}
      </ScrollView>
    </SafeScreen>
  );
}

export function ReviewModeCard({ mode }: { mode: ReviewModeCardData }) {
  const Icon = mode.icon;

  return (
    <View
      className="overflow-hidden rounded-[32px] border border-border-default bg-surface-card"
      style={nativeWindFallbacks.borderDefault}
    >
      <Pressable className="p-5" onPress={mode.onStart}>
        <View className="flex-row items-start justify-between gap-4">
          <View
            className="h-12 w-12 items-center justify-center rounded-2xl border border-border-default bg-surface-canvas"
            style={nativeWindFallbacks.borderDefault}
          >
            <Icon size={20} color={ICON_COLOR} />
          </View>
          <View
            className="rounded-full border border-border-default bg-surface-canvas px-3 py-1"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-xs font-bold text-text-secondary">
              {formatDueLabel(mode.dueCount)}
            </Text>
          </View>
        </View>

        <Text className="mt-5 text-2xl font-bold tracking-tight text-text-primary">
          {mode.title}
        </Text>
        <Text className="mt-3 text-sm leading-5 text-text-secondary">
          {mode.description}
        </Text>

        <View className="mt-5 flex-row flex-wrap gap-2">
          {mode.details.map((detail) => (
            <View
              key={detail}
              className="flex-row items-center rounded-full border border-border-default bg-surface-canvas px-3 py-1.5"
              style={nativeWindFallbacks.borderDefault}
            >
              <Clock3 size={13} color={ICON_COLOR} />
              <Text className="ml-1.5 text-xs font-semibold text-text-secondary">
                {detail}
              </Text>
            </View>
          ))}
        </View>

        <View
          className="mt-6 self-start rounded-full border border-border-default bg-surface-canvas px-4 py-2.5 flex-row items-center"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm font-bold text-text-primary">
            {mode.startLabel}
          </Text>
          <ArrowRight size={15} color={colorTokens.text.primary} style={reviewHubStyles.buttonIcon} />
        </View>
      </Pressable>

      <View
        className="border-t border-border-default px-5 py-3 flex-row items-center justify-between"
        style={nativeWindFallbacks.borderTopDefault}
      >
        <Text className="text-xs text-text-secondary">{mode.secondaryText}</Text>
        <Pressable onPress={mode.onSecondary}>
          <Text className="text-xs font-bold text-text-primary">
            {mode.secondaryLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const reviewHubStyles = StyleSheet.create({
  buttonIcon: {
    marginLeft: 6,
  },
  queueDivider: {
    borderRightColor: colorTokens.border.default,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  scrollContent: {
    padding: 16,
  },
});
