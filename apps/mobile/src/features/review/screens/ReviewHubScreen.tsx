import { contentReviewApi, reviewApi } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Headphones,
  TrendingUp,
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
import {
  normalizeReviewTab,
  selectReviewMode,
  type ReviewDueCounts,
  type ReviewModeId,
} from "../reviewModeSelection";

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
  eyebrow: string;
  description: string;
  emptyTitle: string;
  emptyDescription: string;
  dueCount: number;
  details: string[];
  startLabel: string;
  fallbackLabel: string;
  clearActionLabel?: string;
  icon: typeof Brain;
  onStart: () => void;
};

const EMPTY_DATA: ReviewHubData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: { dueCount: 0, totalCount: 0, items: [] },
};

const ICON_COLOR = colorTokens.text.secondary;

const toDueCounts = (data: ReviewHubData): ReviewDueCounts => ({
  sentence: data.sentence.dueCount,
  reading: data.reading.dueCount,
  podcast: data.podcast.dueCount,
});

export default function ReviewHubScreen() {
  const router = useRouter();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const insets = useSafeAreaInsets();
  const lastReviewMode = useSettingsStore((state) => state.lastReviewMode);
  const setLastReviewMode = useSettingsStore(
    (state) => state.setLastReviewMode,
  );
  const [data, setData] = useState<ReviewHubData>(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedMode, setSelectedMode] = useState<ReviewModeId | null>(null);

  const urlMode = normalizeReviewTab(tab);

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

      const nextData = {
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
      };

      setData(nextData);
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

  // Active mode priority: URL tab, then the current selection, then the
  // recently used mode, then the first mode with due content. selectReviewMode
  // returns null when every queue is empty so the unified empty state shows.
  useEffect(() => {
    setSelectedMode((current) => {
      if (urlMode) return urlMode;
      if (current) return current;
      return selectReviewMode(toDueCounts(data), null, lastReviewMode);
    });
  }, [urlMode, data, lastReviewMode]);

  // Remember the active mode so re-entering the hub restores it.
  useEffect(() => {
    if (selectedMode) {
      setLastReviewMode(selectedMode);
    }
  }, [selectedMode, setLastReviewMode]);

  const openSentenceReview = useCallback(() => {
    router.push(mobileRoutes.reviewQueue() as never);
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
      router.push(
        `/review/podcast/${encodeURIComponent(String(item.id))}` as never,
      );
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
        eyebrow: "SM-2 Recall",
        description:
          "Review due sentences with the existing recall flow, audio, context, and help actions unchanged.",
        emptyTitle: "Sentence queue is clear",
        emptyDescription:
          "There are no due sentence cards right now. Switch to another review mode if it has work ready.",
        dueCount: data.sentence.dueCount,
        details: ["Ready", "Recall", "Audio"],
        startLabel: "Continue sentence review",
        fallbackLabel: "Open sentence review",
        icon: Brain,
        onStart: openSentenceReview,
      },
      {
        id: "reading",
        title: "Article Review",
        eyebrow: "Content Review",
        description:
          "Revisit due articles in the existing Reading experience and collect unclear words or phrases for this session.",
        emptyTitle: "Article queue is clear",
        emptyDescription:
          "No article review item is due. The next article will appear when its schedule is ready.",
        dueCount: data.reading.dueCount,
        details: ["Ready", "Article", "Words"],
        startLabel: "Continue article review",
        fallbackLabel: "Stay in Article review",
        clearActionLabel: "Open library",
        icon: BookOpen,
        onStart: () => openReadingReview(firstReadingItem),
      },
      {
        id: "podcast",
        title: "Podcast Review",
        eyebrow: "Listening Review",
        description:
          "Continue the existing podcast review flow for enrolled episodes without changing playback or transcript behavior.",
        emptyTitle: "Podcast queue is clear",
        emptyDescription:
          "No podcast episode is due. Podcast review will appear here when the current schedule is ready.",
        dueCount: data.podcast.dueCount,
        details: ["Ready", "Listen", "Transcript"],
        startLabel: "Continue podcast review",
        fallbackLabel: "Stay in Podcast review",
        clearActionLabel: "Open podcasts",
        icon: Headphones,
        onStart: () => openPodcastReview(firstPodcastItem),
      },
    ];
  }, [data, openPodcastReview, openReadingReview, openSentenceReview]);

  const totalDue = modeCards.reduce((sum, mode) => sum + mode.dueCount, 0);
  const activeMode = modeCards.find((mode) => mode.id === selectedMode) || null;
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
        <ReviewModeNavigator
          modes={modeCards}
          activeMode={selectedMode}
          onSelect={setSelectedMode}
        />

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
        ) : !error && totalDue === 0 ? (
          <ReviewWorkspaceEmpty />
        ) : !error && activeMode ? (
          <ReviewModeCard mode={activeMode} />
        ) : null}

        {!loading && !error ? (
          <KeepLearning
            onNavigate={(route) => router.push(route as never)}
          />
        ) : null}
      </ScrollView>
    </SafeScreen>
  );
}

function KeepLearning({
  onNavigate,
}: {
  onNavigate: (route: string) => void;
}) {
  const items = [
    {
      title: "Continue reading",
      description: "Pick up where you left off in your articles.",
      route: mobileRoutes.readingIndex(),
      icon: BookOpen,
    },
    {
      title: "Browse podcasts",
      description: "Discover new episodes to listen to.",
      route: mobileRoutes.podcastRoot(),
      icon: Headphones,
    },
    {
      title: "View progress",
      description: "See your learning streaks and stats.",
      route: mobileRoutes.tabStats(),
      icon: TrendingUp,
    },
  ];

  return (
    <View className="mt-6">
      <Text className="text-base font-bold text-text-primary">
        Keep learning
      </Text>
      <View className="mt-3 gap-2">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <Pressable
              key={item.route}
              accessibilityRole="button"
              className="flex-row items-center gap-3 rounded-[20px] border border-border-default bg-surface-card p-3"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => onNavigate(item.route)}
            >
              <View className="h-10 w-10 items-center justify-center rounded-full bg-surface-canvas">
                <Icon size={18} color={ICON_COLOR} />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="text-sm font-bold text-text-primary">
                  {item.title}
                </Text>
                <Text className="mt-0.5 text-xs leading-5 text-text-secondary">
                  {item.description}
                </Text>
              </View>
              <ArrowRight size={16} color={colorTokens.text.secondary} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function ReviewModeNavigator({
  modes,
  activeMode,
  onSelect,
}: {
  modes: ReviewModeCardData[];
  activeMode: ReviewModeId | null;
  onSelect: (mode: ReviewModeId) => void;
}) {
  return (
    <View
      accessibilityRole="tablist"
      className="overflow-hidden rounded-[28px] border border-border-default bg-surface-card"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row">
        {modes.map((mode, index) => {
          const active = mode.id === activeMode;
          return (
            <Pressable
              key={mode.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              className="min-w-0 flex-1 flex-row items-center justify-center gap-2 px-2 py-4"
              style={
                index < modes.length - 1
                  ? reviewHubStyles.queueDivider
                  : undefined
              }
              onPress={() => onSelect(mode.id)}
            >
              <View
                className="h-7 w-7 items-center justify-center rounded-full border"
                style={[
                  nativeWindFallbacks.borderDefault,
                  active
                    ? reviewHubStyles.activeStep
                    : reviewHubStyles.inactiveStep,
                ]}
              >
                <Text
                  className={
                    active
                      ? "text-xs font-bold text-text-inverse"
                      : "text-xs font-bold text-text-secondary"
                  }
                >
                  {index + 1}
                </Text>
              </View>
              <View className="min-w-0">
                <Text
                  className="text-xs font-bold text-text-primary"
                  numberOfLines={1}
                >
                  {mode.id === "reading"
                    ? "Article"
                    : mode.title.replace(" Review", "")}
                </Text>
                <Text
                  className="mt-0.5 text-[11px] text-text-muted"
                  numberOfLines={1}
                >
                  {mode.dueCount} due
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function ReviewWorkspaceEmpty() {
  return (
    <SurfaceCard
      variant="glass"
      className="mt-4 overflow-hidden rounded-[28px] p-5"
    >
      <View
        className="flex-row items-center self-start rounded-full border border-border-default bg-surface-canvas px-3 py-1.5"
        style={nativeWindFallbacks.borderDefault}
      >
        <CheckCircle2 size={14} color={ICON_COLOR} />
        <Text className="ml-2 text-[11px] font-bold uppercase tracking-widest text-text-muted">
          All caught up
        </Text>
      </View>
      <Text className="mt-5 text-3xl font-bold tracking-tight text-text-primary">
        No review items right now
      </Text>
      <Text className="mt-3 text-sm leading-6 text-text-secondary">
        You've finished everything currently due. Come back later, or keep
        learning from your sources.
      </Text>
      <View className="mt-8 items-center">
        <View className="h-28 w-44 items-center justify-end rounded-t-full bg-surface-canvas">
          <View
            className="mb-4 h-24 w-16 rounded-lg border-2 border-border-default bg-surface-card px-3 py-4"
            style={nativeWindFallbacks.borderDefault}
          >
            {[0, 1, 2].map((item) => (
              <View key={item} className="mb-3 flex-row items-center gap-2">
                <Text className="text-xs text-text-muted">✓</Text>
                <View className="h-px flex-1 bg-border-default" />
              </View>
            ))}
          </View>
        </View>
      </View>
      <View
        className="mt-8 border-t border-border-default pt-5"
        style={nativeWindFallbacks.borderTopDefault}
      >
        <Text className="text-[11px] font-bold uppercase tracking-widest text-text-muted">
          Queue status
        </Text>
        <Text className="mt-4 text-4xl font-bold tracking-tight text-text-primary">
          0
        </Text>
        <Text className="mt-1 text-sm text-text-secondary">due now</Text>
      </View>
    </SurfaceCard>
  );
}

export function ReviewModeCard({ mode }: { mode: ReviewModeCardData }) {
  const Icon = mode.icon;
  const hasDue = mode.dueCount > 0;
  const title = hasDue ? mode.title : mode.emptyTitle;
  const description = hasDue ? mode.description : mode.emptyDescription;
  const buttonLabel = hasDue
    ? mode.startLabel
    : mode.clearActionLabel || mode.fallbackLabel;

  return (
    <View
      className="mt-4 overflow-hidden rounded-[28px] border border-border-default bg-surface-card"
      style={nativeWindFallbacks.borderDefault}
    >
      <Pressable className="p-5" onPress={mode.onStart}>
        <View className="flex-row items-start justify-between gap-4">
          <View
            className="flex-row items-center rounded-full border border-border-default bg-surface-canvas px-3 py-1.5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Icon size={14} color={ICON_COLOR} />
            <Text className="ml-2 text-[11px] font-bold uppercase tracking-widest text-text-muted">
              {mode.eyebrow}
            </Text>
          </View>
          <View
            className="rounded-full border border-border-default bg-surface-canvas px-3 py-1"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-xs font-bold text-text-secondary">
              {hasDue ? "Session ready" : "Nothing due for this mode"}
            </Text>
          </View>
        </View>

        <Text className="mt-6 text-[11px] font-bold uppercase tracking-widest text-text-muted">
          {hasDue ? "Review focus" : "Review schedule"}
        </Text>
        <Text className="mt-2 text-3xl font-bold tracking-tight text-text-primary">
          {title}
        </Text>
        <Text className="mt-3 text-sm leading-5 text-text-secondary">
          {description}
        </Text>

        <View className="mt-6 flex-row gap-2">
          {(hasDue ? mode.details : ["Clear", "Learn", "Auto"]).map(
            (detail, index) => (
              <View
                key={detail}
                className="min-w-0 flex-1 rounded-2xl border border-border-default bg-surface-canvas px-3 py-3"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
                  {index === 0
                    ? "Status"
                    : hasDue
                      ? "Focus"
                      : index === 1
                        ? "Next step"
                        : "Schedule"}
                </Text>
                <Text
                  className="mt-1 text-sm font-bold text-text-primary"
                  numberOfLines={1}
                >
                  {detail}
                </Text>
              </View>
            ),
          )}
        </View>

        <View className="mt-6 self-start rounded-full bg-text-primary px-5 py-3 flex-row items-center">
          <Text className="text-sm font-bold text-text-inverse">
            {buttonLabel}
          </Text>
          <ArrowRight
            size={15}
            color={colorTokens.text.inverse}
            style={reviewHubStyles.buttonIcon}
          />
        </View>
      </Pressable>

      <View
        className="border-t border-border-default bg-surface-canvas px-5 py-4 flex-row items-center justify-between"
        style={nativeWindFallbacks.borderTopDefault}
      >
        <View>
          <Text className="text-[11px] font-bold uppercase tracking-widest text-text-muted">
            Queue status
          </Text>
          <Text className="mt-2 text-3xl font-bold tracking-tight text-text-primary">
            {mode.dueCount}
          </Text>
          <Text className="mt-1 text-sm text-text-secondary">due now</Text>
        </View>
        {!hasDue && mode.id !== "sentence" ? (
          <Text className="max-w-[150px] text-right text-xs leading-5 text-text-secondary">
            Next item will appear here when it is due.
          </Text>
        ) : null}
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
  activeStep: {
    backgroundColor: colorTokens.text.primary,
    borderColor: colorTokens.text.primary,
  },
  inactiveStep: {
    backgroundColor: colorTokens.surface.canvas,
  },
  scrollContent: {
    padding: 16,
  },
});
