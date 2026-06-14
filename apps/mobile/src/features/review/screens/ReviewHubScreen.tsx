import { contentReviewApi, reviewApi } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Image } from "expo-image";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Headphones,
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
import { mobileRoutes } from "../../../navigation/routes";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import { trackScreenView } from "../../../utils/analyticsTracker";
import { buildSourceCoverImageSource } from "../../sources/sourceCoverImage";
import { resolveSourceLargeCoverUrl } from "../../sources/sourceCoverUrl";
import {
  normalizeReviewTab,
  selectReviewMode,
  type ReviewDueCounts,
  type ReviewModeId,
} from "../reviewModeSelection";

type SentencePreviewItem = {
  id: number | string;
  sentence_text: string;
  source_title?: string | null;
  chapter_title?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
};

type ReviewItemMetadata = Record<string, unknown>;

type ContentReviewHubItem = {
  id: number | string;
  title: string;
  subtitle?: string | null;
  content_scope_id: string;
  next_due_at?: string | null;
  thumbnail_url?: string | null;
  cover_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  metadata?: ReviewItemMetadata | null;
  metadata_json?: ReviewItemMetadata | null;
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

const DEFAULT_REVIEW_COVER_ASPECT_RATIO = 2 / 3;
const REVIEW_COVER_WIDTH = 220;
const PODCAST_REVIEW_COVER_SIZE = 236;
const ICON_COLOR = colorTokens.text.secondary;

const metadataObject = (item?: ContentReviewHubItem | null) =>
  item?.metadata || item?.metadata_json || null;

const metadataString = (item: ContentReviewHubItem | null | undefined, key: string) => {
  const metadata = metadataObject(item);
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

const contentCoverUrl = (item?: ContentReviewHubItem | null) => {
  const metadata = metadataObject(item);
  return resolveSourceLargeCoverUrl({
    cover: item?.cover ||
      (metadata && typeof metadata.cover === "object"
        ? (metadata.cover as ContentReviewHubItem["cover"])
        : null),
    image_url:
      item?.cover?.image_url ||
      (typeof metadata?.image_url === "string" ? metadata.image_url : null),
    thumbnail_url:
      item?.thumbnail_url ||
      (typeof metadata?.thumbnail_url === "string" ? metadata.thumbnail_url : null),
    cover_url:
      item?.cover_url ||
      (typeof metadata?.cover_url === "string" ? metadata.cover_url : null),
  });
};

const sentenceCoverUrl = (item?: SentencePreviewItem | null) =>
  item ? resolveSourceLargeCoverUrl(item) : undefined;

const sentencePreviewTitle = (item?: SentencePreviewItem | null) => {
  const text = item?.sentence_text?.trim();
  return text || "Sentence Review";
};

const titleGlyph = (value: string) => {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "RL";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || "R"}${parts[1][0] || "L"}`.toUpperCase();
};

const imageLoadAspectRatio = (event: unknown) => {
  const candidate = event as
    | {
        source?: { width?: unknown; height?: unknown };
        nativeEvent?: {
          width?: unknown;
          height?: unknown;
          source?: { width?: unknown; height?: unknown };
        };
      }
    | null
    | undefined;
  const source = candidate?.source ?? candidate?.nativeEvent?.source ?? candidate?.nativeEvent;
  const width = Number(source?.width || 0);
  const height = Number(source?.height || 0);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return width / height;
};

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
          reviewHubStyles.contentMaxWidth,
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
          <ReviewModeCard
            mode={activeMode}
            sentenceItem={data.sentence.items[0]}
            contentItem={
              activeMode.id === "reading"
                ? data.reading.items[0]
                : activeMode.id === "podcast"
                  ? data.podcast.items[0]
                  : undefined
            }
          />
        ) : null}

      </ScrollView>
    </SafeScreen>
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
    <View className="mt-3 items-center gap-4 py-3">
      <ReviewCoverStage
        mode="sentence"
        title="No review items right now"
        subtitle="ALL CAUGHT UP"
        statusLabel="Clear"
      />
      <View className="w-full max-w-[560px] items-center">
        <View
          className="flex-row items-center self-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
          style={nativeWindFallbacks.borderDefault}
        >
          <CheckCircle2 size={14} color={ICON_COLOR} />
          <Text className="ml-2 text-[11px] font-bold uppercase tracking-widest text-text-muted">
            All caught up
          </Text>
        </View>
        <Text className="mt-4 text-center text-3xl font-bold tracking-tight text-text-primary">
          No review items right now
        </Text>
        <Text className="mt-3 text-center text-sm leading-6 text-text-secondary">
          You've finished everything currently due. New review items will appear here when their schedule is ready.
        </Text>
        <View
          className="mt-5 rounded-full border border-border-default bg-surface-card px-4 py-2"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm font-bold text-text-primary">Status: Clear</Text>
        </View>
      </View>
    </View>
  );
}

function ReviewCoverStage({
  mode,
  title,
  subtitle,
  imageUrl,
  statusLabel,
}: {
  mode: ReviewModeId;
  title: string;
  subtitle: string;
  imageUrl?: string;
  statusLabel: string;
}) {
  const imageSource = buildSourceCoverImageSource(imageUrl, null);
  const usesLoadedImageAspect = mode !== "podcast";
  const usesSquareArtworkFrame = mode === "podcast" && Boolean(imageSource);
  const [loadedImageAspect, setLoadedImageAspect] = useState<{
    aspectRatio: number;
    imageUrl?: string;
  } | null>(null);
  const imageAspectRatio =
    usesLoadedImageAspect && loadedImageAspect && loadedImageAspect.imageUrl === imageUrl
      ? loadedImageAspect.aspectRatio
      : null;

  const handleImageLoad = useCallback((event: unknown) => {
    if (!usesLoadedImageAspect) return;
    const aspectRatio = imageLoadAspectRatio(event);
    if (aspectRatio === null) return;
    setLoadedImageAspect((current) =>
      current?.imageUrl === imageUrl && current.aspectRatio === aspectRatio
        ? current
        : { aspectRatio, imageUrl },
    );
  }, [imageUrl, usesLoadedImageAspect]);

  const eyebrow =
    mode === "sentence"
      ? "SM-2 Recall"
      : mode === "reading"
        ? "Content Review"
        : "Listening Review";

  return (
    <View
      accessibilityLabel="Cover first review item"
      className="relative items-center justify-center"
      style={[
        reviewHubStyles.coverStage,
        imageAspectRatio ? { aspectRatio: imageAspectRatio } : undefined,
      ]}
    >
      <View
        style={[
          reviewHubStyles.coverVisualFrame,
          usesSquareArtworkFrame
            ? reviewHubStyles.podcastCoverVisualFrame
            : reviewHubStyles.coverVisualFill,
        ]}
      >
        {imageSource ? (
          <Image
            source={imageSource}
            style={reviewHubStyles.coverImage}
            contentFit="contain"
            onLoad={handleImageLoad}
          />
        ) : (
          <View className="absolute inset-0 items-center justify-center bg-surface-canvas px-8">
            <Text
              className="text-center font-serif text-2xl font-bold leading-8 text-text-primary"
              numberOfLines={4}
            >
              {title}
            </Text>
            <Text
              className="mt-3 text-center text-[10px] font-bold uppercase tracking-widest text-text-secondary"
              numberOfLines={2}
            >
              {subtitle}
            </Text>
          </View>
        )}
        <View className="absolute inset-0" style={reviewHubStyles.coverOverlay} />
        <View className="absolute left-3 right-3 top-3 flex-row items-center justify-between gap-2">
          <View
            className="rounded-full border border-border-default bg-surface-card px-2.5 py-1"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-[10px] font-bold uppercase tracking-widest text-text-primary">
              {eyebrow}
            </Text>
          </View>
          <View className="rounded-full bg-text-primary px-2.5 py-1">
            <Text className="text-[10px] font-bold uppercase tracking-widest text-text-inverse">
              {statusLabel}
            </Text>
          </View>
        </View>
        <View className="absolute bottom-4 left-4 right-4 flex-row items-end justify-between gap-3">
          <Text className="text-3xl font-bold tracking-tight text-text-inverse">
            {titleGlyph(title)}
          </Text>
          <Text
            className="max-w-[160px] text-right text-xs font-bold leading-5 text-text-inverse"
            numberOfLines={2}
          >
            {subtitle}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function ReviewModeCard({
  mode,
  sentenceItem,
  contentItem,
}: {
  mode: ReviewModeCardData;
  sentenceItem?: SentencePreviewItem;
  contentItem?: ContentReviewHubItem;
}) {
  const Icon = mode.icon;
  const hasDue = mode.dueCount > 0;
  const sentenceImageUrl = mode.id === "sentence" ? sentenceCoverUrl(sentenceItem) : undefined;
  const imageUrl = mode.id === "sentence" ? sentenceImageUrl : contentCoverUrl(contentItem);
  const sourceTitle = metadataString(contentItem, "source_title");
  const sideTitle = hasDue
    ? mode.id === "sentence"
      ? mode.title
      : contentItem?.title || mode.title
    : mode.emptyTitle;
  const coverTitle =
    hasDue && mode.id === "sentence"
      ? sentenceImageUrl
        ? sentenceItem?.source_title || mode.title
        : sentencePreviewTitle(sentenceItem)
      : sideTitle;
  const subtitle =
    mode.id === "sentence" && sentenceImageUrl
      ? sentenceItem?.chapter_title || sentenceItem?.source_title || `${mode.dueCount} due`
      : sourceTitle ||
        contentItem?.subtitle ||
        (hasDue ? `${mode.title} · ${mode.dueCount} due` : `${mode.title} · Clear`);
  const description = hasDue ? mode.description : mode.emptyDescription;
  const buttonLabel = hasDue
    ? mode.startLabel
    : mode.clearActionLabel || mode.fallbackLabel;
  const statusLabel = hasDue ? `${mode.dueCount} due` : "Clear";

  return (
    <View className="mt-3 items-center gap-4 py-3">
      <ReviewCoverStage
        mode={mode.id}
        title={coverTitle}
        subtitle={subtitle}
        imageUrl={imageUrl}
        statusLabel={statusLabel}
      />
      <View className="w-full max-w-[560px] items-center">
        <View
          className="flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
          style={nativeWindFallbacks.borderDefault}
        >
          <Icon size={14} color={ICON_COLOR} />
          <Text className="ml-2 text-[11px] font-bold uppercase tracking-widest text-text-muted">
            {hasDue ? "Session ready" : "Nothing due for this mode"}
          </Text>
        </View>
        <Text className="mt-4 text-center text-3xl font-bold tracking-tight text-text-primary">
          {sideTitle}
        </Text>
        <Text className="mt-3 text-center text-sm leading-6 text-text-secondary">
          {description}
        </Text>
        <Pressable
          className="mt-4 flex-row items-center rounded-full bg-text-primary px-5 py-3"
          onPress={mode.onStart}
        >
          <Text className="text-sm font-bold text-text-inverse">
            {buttonLabel}
          </Text>
          <ArrowRight
            size={15}
            color={colorTokens.text.inverse}
            style={reviewHubStyles.buttonIcon}
          />
        </Pressable>
      </View>
    </View>
  );
}

const reviewHubStyles = StyleSheet.create({
  buttonIcon: {
    marginLeft: 6,
  },
  coverStage: {
    aspectRatio: DEFAULT_REVIEW_COVER_ASPECT_RATIO,
    width: REVIEW_COVER_WIDTH,
  },
  coverVisualFrame: {
    backgroundColor: colorTokens.surface.inverse,
    borderColor: colorTokens.border.default,
    borderRadius: 24,
    borderWidth: 1,
    overflow: "hidden",
  },
  coverVisualFill: {
    ...StyleSheet.absoluteFillObject,
  },
  podcastCoverVisualFrame: {
    aspectRatio: 1,
    width: PODCAST_REVIEW_COVER_SIZE,
  },
  coverImage: {
    ...StyleSheet.absoluteFillObject,
    height: "100%",
    width: "100%",
  },
  coverOverlay: {
    backgroundColor: rgbaToken(colorTokens.surface.inverseRgb, 0.18),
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
  contentMaxWidth: {
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
});
