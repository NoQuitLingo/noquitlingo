import { apiGet } from "@lumoralingo/api";
import { useRouter, useLocalSearchParams } from "expo-router";
import {
  AlertTriangle,
  BookOpen,
  Brain,
  Headphones,
  PlayCircle,
  RefreshCw,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { SafeScreen } from "../../../components/ui/SafeScreen";
import { SurfaceCard } from "../../../components/ui/SurfaceCard";
import { mobileRoutes } from "../../../navigation/routes";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { trackScreenView } from "../../../utils/analyticsTracker";

type ReviewTab = "sentence" | "reading" | "podcast";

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

const EMPTY_DATA: ReviewHubData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: { dueCount: 0, totalCount: 0, items: [] },
};

const TAB_META: Array<{
  id: ReviewTab;
  label: string;
  description: string;
  icon: typeof Brain;
}> = [
  {
    id: "sentence",
    label: "Sentence",
    description: "SM-2 cards",
    icon: Brain,
  },
  {
    id: "reading",
    label: "Reading",
    description: "Chapters",
    icon: BookOpen,
  },
  {
    id: "podcast",
    label: "Podcast",
    description: "Episodes",
    icon: Headphones,
  },
];

const normalizeTab = (tab: unknown): ReviewTab => {
  if (tab === "reading" || tab === "podcast" || tab === "sentence") {
    return tab;
  }
  return "sentence";
};

const formatDueLabel = (value?: string | null) => {
  if (!value) return "Due now";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Due now";
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

export default function ReviewHubScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string }>();
  const activeTab = normalizeTab(params.tab);
  const [data, setData] = useState<ReviewHubData>(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    trackScreenView("review_hub", { tab: activeTab });
  }, [activeTab]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sentence, reading, podcast] = await Promise.all([
        apiGet("/api/review/queue?limit=4") as Promise<{
          count?: number;
          items?: SentencePreviewItem[];
        }>,
        apiGet("/api/content-review/reading/queue?limit=20") as Promise<{
          due_count?: number;
          total_count?: number;
          items?: ContentReviewHubItem[];
        }>,
        apiGet("/api/content-review/podcast/queue?limit=20") as Promise<{
          due_count?: number;
          total_count?: number;
          items?: ContentReviewHubItem[];
        }>,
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

  const activeItems = useMemo(() => {
    if (activeTab === "reading") return data.reading.items;
    if (activeTab === "podcast") return data.podcast.items;
    return data.sentence.items;
  }, [activeTab, data]);

  const openSentenceReview = () => {
    router.push(mobileRoutes.reviewQueue() as never);
  };

  const openReadingReview = (item: ContentReviewHubItem) => {
    const query = new URLSearchParams({
      review_item_id: String(item.id),
      review_mode: "content_review",
    });
    router.push(
      `/reading/${encodeURIComponent(item.content_scope_id)}?${query.toString()}` as never,
    );
  };

  const openPodcastReview = (item: ContentReviewHubItem) => {
    router.push(`/review/podcast/${encodeURIComponent(String(item.id))}` as never);
  };

  const renderSummaryCard = ({
    id,
    label,
    description,
    icon: Icon,
  }: (typeof TAB_META)[number]) => {
    const bucket = data[id];
    const totalCount = "totalCount" in bucket ? bucket.totalCount : undefined;
    const isActive = activeTab === id;

    return (
      <TouchableOpacity
        key={id}
        className={`flex-1 rounded-3xl p-3 ${isActive ? "bg-accent-primary" : "border border-border-subtle bg-bg-surface"}`}
        style={isActive ? undefined : nativeWindFallbacks.borderSubtle}
        onPress={() => router.setParams({ tab: id })}
      >
        <Icon size={18} color={isActive ? "#ffffff" : "#1b1f24"} />
        <Text
          className={`mt-3 text-[10px] font-bold uppercase tracking-widest ${isActive ? "text-text-inverse" : "text-text-muted"}`}
        >
          {label}
        </Text>
        <Text
          className={`mt-1 text-3xl font-serif font-bold ${isActive ? "text-text-inverse" : "text-text-primary"}`}
        >
          {bucket.dueCount}
        </Text>
        <Text
          className={`mt-1 text-[10px] ${isActive ? "text-text-inverse" : "text-text-secondary"}`}
        >
          {description}
          {typeof totalCount === "number" ? ` · ${totalCount} total` : ""}
        </Text>
      </TouchableOpacity>
    );
  };

  const renderSentenceContent = () => (
    <View className="gap-4">
      <SurfaceCard variant="glass" className="rounded-3xl p-5">
        <Text className="text-[10px] uppercase tracking-widest text-text-muted font-bold">
          Sentence SM-2
        </Text>
        <Text className="text-xl font-serif font-bold text-text-primary mt-2">
          Keep your sentence cards moving.
        </Text>
        <Text className="text-sm text-text-secondary mt-2 leading-5">
          Reading and Podcast now have separate content-review queues. Sentence
          review stays in the existing focused card flow.
        </Text>
        <TouchableOpacity
          className="mt-5 rounded-2xl bg-accent-primary px-4 py-4 flex-row items-center justify-center"
          onPress={openSentenceReview}
        >
          <PlayCircle size={16} color="#ffffff" />
          <Text className="ml-2 text-text-inverse text-xs font-bold uppercase tracking-widest">
            Open Sentence Review
          </Text>
        </TouchableOpacity>
      </SurfaceCard>

      {data.sentence.items.map((item) => (
        <TouchableOpacity
          key={String(item.id)}
          className="rounded-2xl bg-bg-surface p-4 border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={openSentenceReview}
        >
          <Text className="text-sm text-text-secondary leading-5" numberOfLines={3}>
            {item.sentence_text}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  const renderContentReviewRows = () => {
    const bucket = activeTab === "reading" ? data.reading : data.podcast;
    const emptyText =
      activeTab === "reading"
        ? bucket.totalCount === 0
          ? "Finished Reading chapters will appear here after their first completion."
          : "Reading chapters are enrolled, but nothing is due right now."
        : bucket.totalCount === 0
          ? "Intensive Podcast episodes with unclear marks will appear here."
          : "Podcast review is enrolled, but nothing is due right now.";

    if (bucket.dueCount === 0 || activeItems.length === 0) {
      return (
        <View
          className="rounded-3xl border border-dashed border-border-default bg-bg-surface p-5"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm text-text-secondary leading-5">{emptyText}</Text>
        </View>
      );
    }

    return (
      <View className="gap-3">
        {activeItems.map((item) => {
          const contentItem = item as ContentReviewHubItem;
          const isPodcast = activeTab === "podcast";
          return (
            <SurfaceCard
              key={String(contentItem.id)}
              className="rounded-3xl p-4"
              variant="glass"
            >
              <TouchableOpacity
                className="flex-row items-start justify-between gap-3"
                onPress={() =>
                  isPodcast
                    ? openPodcastReview(contentItem)
                    : openReadingReview(contentItem)
                }
              >
                <View className="flex-1">
                  <Text className="text-base font-bold text-text-primary" numberOfLines={2}>
                    {contentItem.title}
                  </Text>
                  <Text className="text-xs text-text-secondary mt-1" numberOfLines={2}>
                    {contentItem.subtitle || "No subtitle"}
                  </Text>
                  <Text className="text-[10px] uppercase tracking-widest text-text-muted mt-3">
                    {formatDueLabel(contentItem.next_due_at)}
                  </Text>
                </View>
                <View
                  className="rounded-full border border-border-default bg-bg-elevated px-3 py-2"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-[10px] uppercase tracking-widest text-text-primary font-bold">
                    Review
                  </Text>
                </View>
              </TouchableOpacity>
            </SurfaceCard>
          );
        })}
      </View>
    );
  };

  return (
    <SafeScreen>
      <View
        className="px-5 pt-2 pb-4 border-b border-border-default bg-bg-surface"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row items-center justify-between">
          <View>
            <Text className="text-[10px] uppercase tracking-[3px] text-text-muted font-bold">
              Review
            </Text>
            <Text className="text-3xl font-serif font-bold text-text-primary mt-1">
              Practice Queue
            </Text>
          </View>
          <TouchableOpacity
            className="h-11 w-11 rounded-2xl bg-bg-elevated border border-border-default items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => void loadData()}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator size="small" color="#1b1f24" />
            ) : (
              <RefreshCw size={17} color="#1b1f24" />
            )}
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 16, paddingBottom: 32 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="flex-row gap-3 mb-5">{TAB_META.map(renderSummaryCard)}</View>

        {error ? (
          <View
            className="rounded-3xl border border-border-default bg-bg-surface p-4 mb-4 flex-row gap-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <AlertTriangle size={18} color="#b26a00" />
            <Text className="flex-1 text-sm text-text-secondary">{error}</Text>
          </View>
        ) : null}

        {loading ? (
          <View className="items-center justify-center py-16">
            <ActivityIndicator size="large" color="#1b1f24" />
            <Text className="text-text-muted text-xs uppercase tracking-widest mt-3">
              Loading Queues
            </Text>
          </View>
        ) : activeTab === "sentence" ? (
          renderSentenceContent()
        ) : (
          renderContentReviewRows()
        )}
      </ScrollView>
    </SafeScreen>
  );
}
