import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { audiobookApi, podcastApi, reviewApi } from "@nce/api";
import { useSettingsStore } from "@nce/store";
import {
  ChevronLeft,
  CircleAlert,
  Plus,
  Repeat,
  Settings2,
  Trash2,
} from "lucide-react-native";

type UnifiedSourceType = "podcast" | "audiobook";

type SegmentItem = {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
};

type UnclearMark = {
  id: string;
  text: string;
  markTime: number;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export default function UnifiedPlayerRoute() {
  const router = useRouter();
  const { sourceType, contentId } = useLocalSearchParams<{
    sourceType: string;
    contentId: string;
  }>();

  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    null,
  );
  const [unclearMarks, setUnclearMarks] = useState<UnclearMark[]>([]);
  const [studyBasket, setStudyBasket] = useState<string[]>([]);

  const normalizedSourceType =
    sourceType === "podcast" || sourceType === "audiobook"
      ? (sourceType as UnifiedSourceType)
      : null;

  const podcastSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.podcastSubtitleOffsetSeconds,
  );
  const audiobookSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.audiobookSubtitleOffsetSeconds,
  );
  const unclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.unclearMarkAutoReplayCount,
  );
  const setPodcastSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.setPodcastSubtitleOffsetSeconds,
  );
  const setAudiobookSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.setAudiobookSubtitleOffsetSeconds,
  );
  const setUnclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.setUnclearMarkAutoReplayCount,
  );

  const subtitleOffsetSeconds =
    normalizedSourceType === "podcast"
      ? podcastSubtitleOffsetSeconds
      : audiobookSubtitleOffsetSeconds;

  const setSubtitleOffsetSeconds = (value: number) => {
    if (normalizedSourceType === "podcast") {
      setPodcastSubtitleOffsetSeconds(value);
      return;
    }
    setAudiobookSubtitleOffsetSeconds(value);
  };

  const podcastQuery = useQuery({
    queryKey: ["mobile-unified-player", "podcast", contentId],
    queryFn: () => podcastApi.getPlayerContent(Number(contentId)),
    enabled:
      normalizedSourceType === "podcast" &&
      Number.isFinite(Number(contentId)) &&
      Number(contentId) > 0,
  });

  const audiobookQuery = useQuery({
    queryKey: ["mobile-unified-player", "audiobook", contentId],
    queryFn: () => audiobookApi.getBook(contentId || "", 0),
    enabled: normalizedSourceType === "audiobook" && Boolean(contentId),
  });

  const loading = podcastQuery.isLoading || audiobookQuery.isLoading;
  const error = podcastQuery.error || audiobookQuery.error;

  const title =
    normalizedSourceType === "podcast"
      ? podcastQuery.data?.title
      : audiobookQuery.data?.title;

  const segments = useMemo<SegmentItem[]>(() => {
    if (normalizedSourceType === "podcast") {
      const items = podcastQuery.data?.blocks || [];
      return items
        .filter(
          (block) =>
            typeof block.start_time === "number" &&
            typeof block.end_time === "number" &&
            typeof block.text === "string" &&
            block.text.trim().length > 0,
        )
        .map((block, index) => ({
          id: `podcast-${index}`,
          text: block.text,
          startTime: block.start_time,
          endTime: block.end_time,
        }));
    }

    const items = audiobookQuery.data?.blocks || [];
    return items
      .filter(
        (block) =>
          block.type === "audio_segment" &&
          typeof block.start_time === "number" &&
          typeof block.end_time === "number",
      )
      .map((block, index) => ({
        id: `audiobook-${index}`,
        text: block.text || block.sentences?.join(" ") || "",
        startTime: block.start_time as number,
        endTime: block.end_time as number,
      }))
      .filter((item) => item.text.trim().length > 0);
  }, [
    audiobookQuery.data?.blocks,
    normalizedSourceType,
    podcastQuery.data?.blocks,
  ]);

  const selectedSegment = useMemo(
    () => segments.find((segment) => segment.id === selectedSegmentId) ?? null,
    [segments, selectedSegmentId],
  );

  const adjustedSegments = useMemo(() => {
    if (subtitleOffsetSeconds === 0) {
      return segments;
    }
    return segments.map((segment) => {
      const nextStart = Math.max(0, segment.startTime + subtitleOffsetSeconds);
      const nextEnd = Math.max(
        nextStart + 0.1,
        segment.endTime + subtitleOffsetSeconds,
      );
      return {
        ...segment,
        startTime: nextStart,
        endTime: nextEnd,
      };
    });
  }, [segments, subtitleOffsetSeconds]);

  const addToReviewMutation = useMutation({
    mutationFn: (text: string) => {
      const normalized = text.trim();
      if (!normalized) {
        throw new Error("Empty text");
      }
      return reviewApi.addToQueue({
        word: normalized,
        sentence: normalized,
        source_id: `${normalizedSourceType}:${contentId}:unified-player`,
        source_type: normalizedSourceType ?? undefined,
      });
    },
    onSuccess: () => {
      Alert.alert("Added", "Added selection to review queue.");
    },
    onError: (mutationError) => {
      Alert.alert(
        "Failed",
        mutationError instanceof Error
          ? mutationError.message
          : "Failed to add to review queue.",
      );
    },
  });

  const openNativePlayer = (startAt?: number) => {
    if (!normalizedSourceType || !contentId) {
      return;
    }

    const startAtParam =
      typeof startAt === "number" && Number.isFinite(startAt)
        ? Math.max(0, startAt)
        : undefined;

    if (normalizedSourceType === "podcast") {
      router.push({
        pathname: "/podcast/intensive",
        params: {
          episodeId: contentId,
          ...(startAtParam !== undefined
            ? { startAt: String(startAtParam) }
            : {}),
        },
      });
      return;
    }

    router.push({
      pathname: "/audiobook/[bookId]",
      params: {
        bookId: contentId,
        ...(startAtParam !== undefined
          ? { startAt: String(startAtParam) }
          : {}),
      },
    });
  };

  const markUnclear = () => {
    if (!selectedSegment) {
      Alert.alert("No selection", "Select a sentence first.");
      return;
    }

    const markId = `${selectedSegment.id}-${Date.now()}`;
    setUnclearMarks((prev) =>
      [
        ...prev,
        {
          id: markId,
          text: selectedSegment.text,
          markTime: selectedSegment.startTime,
        },
      ].sort((a, b) => a.markTime - b.markTime),
    );
  };

  const addSelectionToBasket = () => {
    if (!selectedSegment) {
      Alert.alert("No selection", "Select a sentence first.");
      return;
    }
    setStudyBasket((prev) => {
      if (prev.includes(selectedSegment.text)) {
        return prev;
      }
      return [...prev, selectedSegment.text];
    });
  };

  if (!normalizedSourceType || !contentId) {
    return (
      <SafeAreaView className="flex-1 bg-bg-base items-center justify-center px-6">
        <Text className="text-accent-danger font-bold mb-3">
          Unsupported source
        </Text>
        <TouchableOpacity
          onPress={() => router.replace("/nav")}
          className="px-4 py-2 rounded-lg bg-bg-surface border border-border-default"
        >
          <Text className="text-text-primary">Back to Nav</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center bg-bg-base">
        <ActivityIndicator size="large" color="#00FF94" />
      </View>
    );
  }

  if (error) {
    return (
      <SafeAreaView className="flex-1 bg-bg-base items-center justify-center px-6">
        <CircleAlert size={28} color="#ff4d4f" />
        <Text className="text-accent-danger font-bold mt-3 mb-2">
          Failed to load player
        </Text>
        <Text className="text-text-muted text-center">
          {error instanceof Error ? error.message : "Please retry."}
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <View className="h-14 flex-row items-center px-4 border-b border-border-default bg-bg-surface">
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft size={24} color="#E0E0E0" />
        </TouchableOpacity>
        <View className="ml-2 flex-1">
          <Text className="text-text-primary font-bold" numberOfLines={1}>
            {title || "Unified Player"}
          </Text>
          <Text className="text-text-muted text-[10px] uppercase">
            {normalizedSourceType} unified intensive
          </Text>
        </View>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 16, paddingBottom: 130 }}
      >
        <View className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4">
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Subtitle Offset
            </Text>
            <Settings2 size={14} color="#8A8A8A" />
          </View>
          <Text className="text-text-muted text-xs mb-3">
            Current: {subtitleOffsetSeconds >= 0 ? "+" : ""}
            {subtitleOffsetSeconds.toFixed(1)}s
          </Text>
          <View className="flex-row gap-2">
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              onPress={() =>
                setSubtitleOffsetSeconds(
                  clamp(subtitleOffsetSeconds - 0.1, -5, 5),
                )
              }
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                -0.1s
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              onPress={() => setSubtitleOffsetSeconds(0)}
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                Reset
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              onPress={() =>
                setSubtitleOffsetSeconds(
                  clamp(subtitleOffsetSeconds + 0.1, -5, 5),
                )
              }
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                +0.1s
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4">
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Focus + Unclear
            </Text>
            <Text className="text-text-muted text-xs">
              Replay x{Math.max(0, unclearMarkAutoReplayCount)}
            </Text>
          </View>
          <View className="flex-row gap-2 mb-3">
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-accent-warning/10 border border-accent-warning/30"
              onPress={markUnclear}
            >
              <Text className="text-accent-warning text-xs font-bold uppercase">
                Mark Unclear
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-accent-info/10 border border-accent-info/30"
              onPress={() => {
                if (!selectedSegment) {
                  Alert.alert("No selection", "Select a sentence first.");
                  return;
                }
                openNativePlayer(selectedSegment.startTime);
              }}
            >
              <View className="flex-row items-center">
                <Repeat size={12} color="#00E0FF" />
                <Text className="text-accent-info text-xs font-bold uppercase ml-1">
                  Focus Replay
                </Text>
              </View>
            </TouchableOpacity>
          </View>

          <View className="flex-row items-center gap-2">
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              onPress={() =>
                setUnclearMarkAutoReplayCount(
                  clamp(unclearMarkAutoReplayCount - 1, 0, 5),
                )
              }
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                Replay -1
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              onPress={() =>
                setUnclearMarkAutoReplayCount(
                  clamp(unclearMarkAutoReplayCount + 1, 0, 5),
                )
              }
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                Replay +1
              </Text>
            </TouchableOpacity>
          </View>

          {unclearMarks.length > 0 ? (
            <View className="mt-3 border-t border-border-default pt-3">
              {unclearMarks.map((mark) => (
                <View key={mark.id} className="mb-2">
                  <Text className="text-text-muted text-[10px] mb-0.5">
                    {Math.floor(mark.markTime)}s
                  </Text>
                  <Text
                    className="text-text-secondary text-xs"
                    numberOfLines={2}
                  >
                    {mark.text}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        <View className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4">
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Study Basket
            </Text>
            <Text className="text-text-muted text-xs">
              {studyBasket.length} items
            </Text>
          </View>
          <View className="flex-row gap-2 mb-3">
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-accent-primary/10 border border-accent-primary/30"
              onPress={addSelectionToBasket}
            >
              <View className="flex-row items-center">
                <Plus size={12} color="#00FF94" />
                <Text className="text-accent-primary text-xs font-bold uppercase ml-1">
                  Add Selection
                </Text>
              </View>
            </TouchableOpacity>
          </View>
          {studyBasket.map((item) => (
            <View
              key={item}
              className="mb-2 bg-bg-elevated border border-border-default rounded-lg p-2.5"
            >
              <Text
                className="text-text-secondary text-xs mb-2"
                numberOfLines={2}
              >
                {item}
              </Text>
              <View className="flex-row gap-2">
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-accent-info/10 border border-accent-info/30"
                  disabled={addToReviewMutation.isPending}
                  onPress={() => addToReviewMutation.mutate(item)}
                >
                  <Text className="text-accent-info text-[10px] font-bold uppercase">
                    Add to Review
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-bg-base border border-border-default"
                  onPress={() =>
                    setStudyBasket((prev) =>
                      prev.filter((entry) => entry !== item),
                    )
                  }
                >
                  <View className="flex-row items-center">
                    <Trash2 size={11} color="#B8B8B8" />
                    <Text className="text-text-secondary text-[10px] font-bold uppercase ml-1">
                      Remove
                    </Text>
                  </View>
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>

        <View className="bg-bg-surface border border-border-default rounded-xl p-4">
          <Text className="text-text-primary font-semibold mb-2">
            Transcript Segments
          </Text>
          {adjustedSegments.length === 0 ? (
            <Text className="text-text-muted text-sm">
              No segments available.
            </Text>
          ) : (
            adjustedSegments.map((segment) => {
              const selected = segment.id === selectedSegmentId;
              return (
                <TouchableOpacity
                  key={segment.id}
                  className={`mb-2 p-3 rounded-lg border ${
                    selected
                      ? "bg-accent-primary/10 border-accent-primary/40"
                      : "bg-bg-elevated border-border-default"
                  }`}
                  onPress={() => setSelectedSegmentId(segment.id)}
                >
                  <Text className="text-text-muted text-[10px] mb-1">
                    {Math.floor(segment.startTime)}s -{" "}
                    {Math.floor(segment.endTime)}s
                  </Text>
                  <Text className="text-text-secondary text-sm">
                    {segment.text}
                  </Text>
                </TouchableOpacity>
              );
            })
          )}
        </View>
      </ScrollView>

      <View className="absolute left-0 right-0 bottom-0 px-4 py-3 border-t border-border-default bg-bg-surface">
        <TouchableOpacity
          className="w-full rounded-xl bg-accent-primary/15 border border-accent-primary/30 py-3 items-center"
          onPress={() => openNativePlayer(selectedSegment?.startTime)}
        >
          <Text className="text-accent-primary font-bold uppercase text-xs">
            Open Native Intensive Player
          </Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
