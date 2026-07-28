import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  FlatList,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter, Stack } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  Play,
  Pause,
  SkipBack,
  SkipForward,
} from "lucide-react-native";
import {
  audiobookApi,
  proficiencyApi,
  type AudiobookBundle,
  type AudiobookProgressResponse,
} from "@lumoralingo/api";
import {
  createMediaLearningContextSurface,
  filterCollocationsByLevel,
  notifyContentProgressChanged,
  useCollocationLoader,
  type LookupOrigin,
} from "@lumoralingo/shared";
import { useSettingsStore } from "@lumoralingo/store";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import { useEffectiveHighlightSets } from "../../src/lib/activeWordbookSnapshot";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { useWordExplainer } from "../../src/hooks/useWordExplainer";
import { NativeSentence } from "../../src/features/reading/native/NativeSentence";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import CollocationLevelSwitch from "../../src/components/content/CollocationLevelSwitch";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";
import { useFocusedLearningContextSource } from "../../src/learningContext/useFocusedLearningContextSource";
import {
  clampAudiobookSeekSeconds,
  getAudiobookResumeSeconds,
  getAudiobookProgressPercent,
  parseAudiobookStartAtSeconds,
} from "../../src/features/audiobook/audiobookProgress";

type SubtitleSegment = {
  text: string;
  startTime: number;
  endTime: number;
};

function resolveAudioUrl(
  bundle: AudiobookBundle,
  bookId: string,
  track: number,
) {
  const base = getApiBaseUrl();
  const fallback = `${base}/api/content/audiobook/${encodeURIComponent(bookId)}/audio?track=${track}`;

  if (!bundle.audio_url) return fallback;
  if (
    bundle.audio_url.startsWith("http://") ||
    bundle.audio_url.startsWith("https://")
  ) {
    return bundle.audio_url;
  }
  return `${base}${bundle.audio_url}`;
}

export default function AudiobookPlayerScreen() {
  const { bookId, startAt } = useLocalSearchParams<{
    bookId: string;
    startAt?: string | string[];
  }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const initialSeekSeconds = parseAudiobookStartAtSeconds(startAt);
  const hasExplicitStartAt = initialSeekSeconds !== null;
  const [track, setTrack] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [positionMillis, setPositionMillis] = useState(0);
  const [durationMillis, setDurationMillis] = useState(0);
  const soundRef = useRef<AudioPlayer | null>(null);
  const progressDataRef = useRef<AudiobookProgressResponse | null | undefined>(
    undefined,
  );
  const latestDurationSecondsRef = useRef(0);
  const latestPositionSecondsRef = useRef(0);
  const soundStatusSubscriptionRef = useRef<{ remove: () => void } | null>(
    null,
  );

  useEffect(() => {
    if (!bookId) return;
    trackScreenView("audiobook_player", { content_id: bookId });
  }, [bookId]);

  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel,
  );
  const setCollocationDisplayLevel = useSettingsStore(
    (state) => state.setCollocationDisplayLevel,
  );
  const highlightState = useEffectiveHighlightSets();
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const effectiveKnownWords = useMemo(
    () =>
      new Set([
        ...highlightState.masteredWordSet,
        ...highlightState.masteredPhraseSet,
        ...sessionKnownWords,
      ]),
    [
      highlightState.masteredPhraseSet,
      highlightState.masteredWordSet,
      sessionKnownWords,
    ],
  );

  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({ prefetchAhead: 8 });

  const {
    selectedWord,
    inspectorData,
    isInspecting,
    isExplaining,
    contextExplanation,
    currentSentenceContext,
    isPhrase,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    contextualLookupSession,
    conversation,
    openLookup,
    setExtraContext,
    closeInspector,
    changeExplainStyle,
    generateImage,
  } = useWordExplainer();

  const { data, isLoading, error } = useQuery({
    queryKey: ["audiobook", "detail", bookId, track],
    queryFn: () => audiobookApi.getBook(bookId || "", track),
    enabled: !!bookId,
  });

  const progressQuery = useQuery({
    queryKey: ["audiobook", "content-progress", bookId],
    queryFn: () => audiobookApi.getProgress(bookId || ""),
    enabled: !!bookId && track === 0 && !hasExplicitStartAt,
  });

  useEffect(() => {
    progressDataRef.current = progressQuery.data;
  }, [progressQuery.data]);

  const tracks = data?.metadata?.tracks || [];

  const segments = useMemo<SubtitleSegment[]>(() => {
    if (!data?.blocks) return [];
    return data.blocks
      .filter(
        (block) =>
          block.type === "audio_segment" &&
          typeof block.start_time === "number" &&
          typeof block.end_time === "number",
      )
      .map((block) => ({
        text: block.text || block.sentences?.join(" ") || "",
        startTime: block.start_time as number,
        endTime: block.end_time as number,
      }))
      .filter((seg) => seg.text.trim().length > 0);
  }, [data?.blocks]);

  const currentTime = positionMillis / 1000;
  const shouldWaitForProgress =
    !!bookId && track === 0 && !hasExplicitStartAt && !progressQuery.isFetched;
  const activeSegmentIndex = useMemo(() => {
    return segments.findIndex(
      (seg) => currentTime >= seg.startTime && currentTime <= seg.endTime + 0.2,
    );
  }, [segments, currentTime]);
  const [learningContextSegmentIndex, setLearningContextSegmentIndex] =
    useState<number | null>(null);
  const audiobookResourceId = bookId
    ? `audiobook:${bookId}:${Math.max(0, track)}`
    : "";
  const roundedLearningContextPositionSeconds = Math.floor(
    Math.max(0, currentTime),
  );
  const audiobookLearningContextSurface = useMemo(
    () =>
      audiobookResourceId
        ? createMediaLearningContextSurface({
            id: "mobile:audiobook-player",
            platform: "mobile",
            title: data?.title || "Audiobook",
            priority: 50,
            resource: {
              type: "audiobook_chapter",
              id: audiobookResourceId,
              title: data?.title,
              sourceId: bookId,
            },
            sourceType: "audiobook",
            playback: {
              isPlaying,
              positionSec: roundedLearningContextPositionSeconds,
              durationSec: durationMillis / 1000,
            },
            activeSegmentIndex:
              learningContextSegmentIndex ?? Math.max(0, activeSegmentIndex),
            segments: segments.map((segment, index) => ({
              index,
              text: segment.text,
              startSeconds: segment.startTime,
              endSeconds: segment.endTime,
            })),
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
                  sentenceIndex: learningContextSegmentIndex ?? undefined,
                  sentenceText: currentSentenceContext,
                  sourceId: audiobookResourceId,
                }
              : undefined,
          })
        : null,
    [
      activeSegmentIndex,
      audiobookResourceId,
      bookId,
      currentSentenceContext,
      data?.title,
      durationMillis,
      isPlaying,
      learningContextSegmentIndex,
      roundedLearningContextPositionSeconds,
      segments,
      selectedWord,
    ],
  );

  useFocusedLearningContextSource(
    "mobile:audiobook-player",
    audiobookLearningContextSurface
      ? {
          surface: audiobookLearningContextSurface,
          role: "primary",
          attention: "focused",
          signature: `${audiobookResourceId}:${learningContextSegmentIndex ?? Math.max(0, activeSegmentIndex)}:${roundedLearningContextPositionSeconds}:${isPlaying ? "playing" : "paused"}:${selectedWord || ""}`,
        }
      : null,
  );

  useEffect(() => {
    if (!segments.length) return;
    const center = activeSegmentIndex >= 0 ? activeSegmentIndex : 0;

    const visible = segments
      .slice(Math.max(0, center - 2), Math.min(segments.length, center + 4))
      .map((s) => s.text)
      .filter((s) => s && s.trim().length > 0);
    const ahead = segments
      .slice(Math.max(0, center + 4), Math.min(segments.length, center + 12))
      .map((s) => s.text)
      .filter((s) => s && s.trim().length > 0);

    if (visible.length) {
      void loadCollocations(visible);
    }
    if (ahead.length) {
      prefetchCollocations(ahead);
    }
  }, [segments, activeSegmentIndex, loadCollocations, prefetchCollocations]);

  const handleAudiobookWordPress = useCallback(
    (
      word: string,
      sentence: string,
      sentenceIndex: number,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      const resolvedIndex = Math.max(0, sentenceIndex);
      const segment = segments[resolvedIndex];
      setLearningContextSegmentIndex(resolvedIndex);
      setExtraContext({
        prevSentence:
          resolvedIndex > 0 ? segments[resolvedIndex - 1]?.text || null : null,
        nextSentence:
          resolvedIndex < segments.length - 1
            ? segments[resolvedIndex + 1]?.text || null
            : null,
      });
      openLookup({
        text: word,
        sentence,
        keyWord,
        sceneKind: "audiobook",
        source: {
          sourceType: "audiobook",
          resourceId: audiobookResourceId,
          sourceId: audiobookResourceId
            ? `${audiobookResourceId}:${resolvedIndex}`
            : null,
          sourceTitle: data?.title || null,
        },
        location: {
          segmentIndex: resolvedIndex,
          startSeconds: segment?.startTime,
          endSeconds: segment?.endTime,
          positionSeconds: currentTime,
        },
        contextWindow: segments
          .slice(Math.max(0, resolvedIndex - 3), resolvedIndex + 4)
          .map((item, index) => ({
            text: item.text,
            index: Math.max(0, resolvedIndex - 3) + index,
            startSeconds: item.startTime,
            endSeconds: item.endTime,
          })),
        lookupOrigin,
      });
    },
    [
      audiobookResourceId,
      currentTime,
      data?.title,
      openLookup,
      segments,
      setExtraContext,
    ],
  );

  const renderSegmentText = useCallback(
    (segmentText: string, sentenceIndex: number) => {
      const raw = getCollocations(segmentText) || [];
      const collocations = filterCollocationsByLevel(
        raw,
        collocationDisplayLevel,
      );
      return (
        <NativeSentence
          text={segmentText}
          sentenceIndex={sentenceIndex}
          showHighlights={true}
          highlightSet={highlightState.wordbookWordSet}
          studyWordSet={highlightState.studyWordSet}
          studyPhraseSet={highlightState.studyPhraseSet}
          wordbookPhraseSet={highlightState.wordbookPhraseSet}
          knownWords={effectiveKnownWords}
          collocations={collocations}
          onWordPress={(word, sentence, _index, keyWord) =>
            handleAudiobookWordPress(word, sentence, sentenceIndex, keyWord)
          }
        />
      );
    },
    [
      collocationDisplayLevel,
      effectiveKnownWords,
      getCollocations,
      handleAudiobookWordPress,
      highlightState.studyPhraseSet,
      highlightState.studyWordSet,
      highlightState.wordbookWordSet,
      highlightState.wordbookPhraseSet,
    ],
  );

  useEffect(() => {
    const setup = async () => {
      if (!data || !bookId) return;
      if (shouldWaitForProgress) return;

      if (soundRef.current) {
        soundStatusSubscriptionRef.current?.remove();
        soundStatusSubscriptionRef.current = null;
        soundRef.current.pause();
        soundRef.current.remove();
        soundRef.current = null;
      }

      const audioUrl = resolveAudioUrl(data, bookId, track);

      const sound = createAudioPlayer(
        { uri: audioUrl },
        { updateInterval: 250 },
      );
      const subscription = sound.addListener(
        "playbackStatusUpdate",
        (status: AudioStatus) => {
          if (!status.isLoaded) return;
          const durationSeconds =
            typeof status.duration === "number" &&
            Number.isFinite(status.duration)
              ? Math.max(0, status.duration)
              : 0;
          latestPositionSecondsRef.current = status.currentTime;
          latestDurationSecondsRef.current = durationSeconds;
          setPositionMillis(status.currentTime * 1000);
          setDurationMillis(durationSeconds > 0 ? durationSeconds * 1000 : 0);
          setIsPlaying(status.playing);
          setIsBuffering(status.isBuffering);
        },
      );

      soundRef.current = sound;
      soundStatusSubscriptionRef.current = subscription;
      const setupSeekSeconds = hasExplicitStartAt
        ? (initialSeekSeconds ?? 0)
        : track === 0
          ? (getAudiobookResumeSeconds(progressDataRef.current) ?? 0)
          : 0;

      latestDurationSecondsRef.current = 0;
      setDurationMillis(0);
      setIsPlaying(false);
      if (setupSeekSeconds > 0) {
        await sound.seekTo(setupSeekSeconds);
        latestPositionSecondsRef.current = setupSeekSeconds;
        setPositionMillis(setupSeekSeconds * 1000);
      } else {
        latestPositionSecondsRef.current = 0;
        setPositionMillis(0);
      }
    };

    setup().catch((e) => console.error("Failed to setup audiobook audio", e));

    return () => {
      if (soundRef.current) {
        soundStatusSubscriptionRef.current?.remove();
        soundStatusSubscriptionRef.current = null;
        try {
          soundRef.current.pause();
          soundRef.current.remove();
        } catch {
          // Ignore teardown races from already-removed players.
        }
        soundRef.current = null;
      }
    };
  }, [
    data,
    bookId,
    hasExplicitStartAt,
    initialSeekSeconds,
    shouldWaitForProgress,
    track,
  ]);

  const persistProgressAt = useCallback(
    async (positionSeconds: number) => {
      if (!bookId || track !== 0) return;
      const safePositionSeconds = Math.max(0, positionSeconds);
      const durationSeconds = Math.max(0, latestDurationSecondsRef.current);

      await audiobookApi.putProgress(bookId, {
        duration_seconds: durationSeconds,
        is_finished:
          durationSeconds > 0 && safePositionSeconds >= durationSeconds - 1,
        last_mode: "timeline",
        position_seconds: safePositionSeconds,
        track_index: track,
      });
      notifyContentProgressChanged({
        sourceType: "audiobook",
        contentId: bookId,
        status: "progress",
        origin: "mobile",
      });
      queryClient.setQueryData(["audiobook", "content-progress", bookId], {
        book_id: bookId,
        duration_seconds: durationSeconds,
        is_finished:
          durationSeconds > 0 && safePositionSeconds >= durationSeconds - 1,
        last_mode: "timeline",
        position_seconds: safePositionSeconds,
        track_index: track,
        updated_at: new Date().toISOString(),
      });
    },
    [bookId, queryClient, track],
  );

  useEffect(() => {
    return () => {
      void persistProgressAt(latestPositionSecondsRef.current).catch((e) => {
        console.warn("Failed to persist audiobook progress", e);
      });
    };
  }, [persistProgressAt]);

  const togglePlay = async () => {
    if (!soundRef.current) return;
    if (isPlaying) {
      soundRef.current.pause();
      void persistProgressAt(currentTime).catch((e) => {
        console.warn("Failed to persist audiobook progress", e);
      });
      trackEvent({
        event_name: "audiobook_pause",
        module: "audiobook",
        action: "pause",
        source_type: "audiobook",
        content_id: bookId,
        position_seconds: currentTime,
      });
    } else {
      soundRef.current.play();
      trackEvent({
        event_name: "audiobook_play",
        module: "audiobook",
        action: "play",
        source_type: "audiobook",
        content_id: bookId,
        position_seconds: currentTime,
      });
    }
  };

  const handleTranscribe = async () => {
    if (!bookId) return;
    setIsTranscribing(true);
    try {
      await audiobookApi.transcribe(bookId, track, true);
      showNativeNotice({
        title: "Transcription started",
        message:
          "Subtitle generation is running in the background. Refresh in a moment.",
        tone: "info",
      });
      trackEvent({
        event_name: "audiobook_transcribe",
        module: "audiobook",
        action: "transcribe",
        source_type: "audiobook",
        content_id: `${bookId}:${track}`,
      });
      await queryClient.invalidateQueries({
        queryKey: ["audiobook", "detail", bookId, track],
      });
    } catch (e: any) {
      trackEvent({
        event_name: "audiobook_transcribe_failed",
        module: "audiobook",
        action: "transcribe",
        source_type: "audiobook",
        content_id: `${bookId}:${track}`,
        success: false,
      });
      void showNativeAlert({
        title: "Transcription failed",
        message: e?.message || "Please try again.",
      });
    } finally {
      setIsTranscribing(false);
    }
  };

  const seekTo = async (seconds: number) => {
    if (!soundRef.current) return;
    const knownDurationSeconds =
      latestDurationSecondsRef.current > 0
        ? latestDurationSecondsRef.current
        : durationMillis / 1000;
    const nextSeconds = clampAudiobookSeekSeconds(
      seconds,
      knownDurationSeconds,
    );
    const nextMillis = nextSeconds * 1000;
    await soundRef.current.seekTo(nextSeconds);
    latestPositionSecondsRef.current = nextSeconds;
    setPositionMillis(nextMillis);
    void persistProgressAt(nextSeconds).catch((e) => {
      console.warn("Failed to persist audiobook progress", e);
    });
    trackEvent({
      event_name: "audiobook_seek",
      module: "audiobook",
      action: "seek",
      source_type: "audiobook",
      content_id: bookId,
      position_seconds: nextSeconds,
    });
  };

  const progress = getAudiobookProgressPercent(positionMillis, durationMillis);

  const onMarkAsKnown = useCallback(
    async (word: string) => {
      try {
        await proficiencyApi.updateWordStatus(word.toLowerCase(), "mastered");
        setSessionKnownWords((previous) =>
          new Set(previous).add(word.toLowerCase()),
        );
        closeInspector();
      } catch {
        void showNativeAlert({
          title: "Word update failed",
          message: "Failed to mark word as known.",
        });
      }
    },
    [closeInspector],
  );

  const onAddToReview = useCallback(
    async (word: string) => {
      try {
        await proficiencyApi.updateWordStatus(word.toLowerCase(), "learning");
        closeInspector();
      } catch {
        void showNativeAlert({
          title: "Review update failed",
          message: "Failed to add word to review.",
        });
      }
    },
    [closeInspector],
  );

  if (!bookId) {
    return null;
  }

  if (isLoading) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <ActivityIndicator color={colorTokens.text.primary} size="large" />
      </View>
    );
  }

  if (error || !data) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <View className="flex-1 justify-center items-center px-6">
          <Text className="text-action-destructive-bg font-bold mb-2">
            Failed to load audiobook
          </Text>
          <TouchableOpacity
            onPress={() => router.back()}
            className="bg-surface-card px-4 py-3 rounded-lg mt-3"
          >
            <Text className="text-text-primary">Go Back</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <Stack.Screen options={{ headerShown: false }} />

      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft size={24} color={colorTokens.text.secondary} />
        </TouchableOpacity>
        <Text
          className="text-text-primary font-bold ml-2 flex-1"
          numberOfLines={1}
        >
          {data.title}
        </Text>
      </View>

      <View
        className="px-4 py-2 border-b border-border-default"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <CollocationLevelSwitch
          value={collocationDisplayLevel}
          onChange={setCollocationDisplayLevel}
        />
      </View>

      {tracks.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="px-4 py-3 border-b border-border-default"
          style={nativeWindFallbacks.borderBottomDefault}
          contentContainerStyle={{ paddingRight: 16 }}
        >
          {tracks.map((item) => (
            <TouchableOpacity
              key={item.index}
              onPress={() => setTrack(item.index)}
              className={`mr-2 px-3 py-2 rounded-lg border ${
                item.index === track
                  ? "border-action-primary-bg"
                  : "bg-surface-card border-border-default"
              }`}
              style={
                item.index === track
                  ? nativeWindFallbacks.primarySelected
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text
                className={`text-xs font-bold ${
                  item.index === track
                    ? "text-action-primary-bg"
                    : "text-text-secondary"
                }`}
              >
                {item.title || `Track ${item.index + 1}`}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      <View
        className="px-4 py-4 border-b border-border-default"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row justify-end mb-3">
          <TouchableOpacity
            className="px-3 py-2 rounded-lg border border-border-default bg-surface-card"
            style={nativeWindFallbacks.borderDefault}
            onPress={handleTranscribe}
            disabled={isTranscribing}
          >
            <Text className="text-text-secondary text-xs font-bold">
              {isTranscribing ? "TRANSCRIBING..." : "TRANSCRIBE"}
            </Text>
          </TouchableOpacity>
        </View>
        <View className="h-1 bg-surface-raised rounded-full overflow-hidden mb-2">
          <View
            className="h-full bg-action-primary-bg"
            style={{ width: `${progress}%` }}
          />
        </View>
        <View className="flex-row justify-between mb-4">
          <Text className="text-text-muted text-xs">
            {Math.floor(currentTime)}s
          </Text>
          <Text className="text-text-muted text-xs">
            {Math.floor(durationMillis / 1000)}s
          </Text>
        </View>

        <View className="flex-row items-center justify-center">
          <TouchableOpacity
            onPress={() => seekTo(currentTime - 10)}
            className="p-2"
          >
            <SkipBack size={24} color={colorTokens.text.secondary} />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={togglePlay}
            className="mx-6 w-14 h-14 rounded-full bg-action-primary-bg items-center justify-center"
            disabled={isBuffering}
          >
            {isBuffering ? (
              <ActivityIndicator
                size="small"
                color={colorTokens.text.inverse}
              />
            ) : isPlaying ? (
              <Pause size={28} color={colorTokens.text.inverse} />
            ) : (
              <Play size={28} color={colorTokens.text.inverse} />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => seekTo(currentTime + 15)}
            className="p-2"
          >
            <SkipForward size={24} color={colorTokens.text.secondary} />
          </TouchableOpacity>
        </View>
      </View>

      <FlatList
        data={segments}
        keyExtractor={(segment, index) => `${segment.startTime}-${index}`}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: 30,
        }}
        ListEmptyComponent={
          <Text className="text-text-muted text-center mt-10">
            No subtitle segments for this track.
          </Text>
        }
        renderItem={({ item: segment, index }) => (
          <TouchableOpacity
            className={`p-3 rounded-lg mb-2 border ${
              index === activeSegmentIndex
                ? "border-action-primary-bg"
                : "bg-surface-card border-border-default"
            }`}
            style={
              index === activeSegmentIndex
                ? nativeWindFallbacks.primarySoft
                : nativeWindFallbacks.borderDefault
            }
            onPress={() => seekTo(segment.startTime)}
          >
            {renderSegmentText(segment.text, index)}
          </TouchableOpacity>
        )}
      />

      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        isInspecting={isInspecting}
        isExplaining={isExplaining}
        selectedWord={selectedWord}
        isPhrase={isPhrase}
        explainStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        imagePrompt={imagePrompt}
        onExplainStyle={changeExplainStyle}
        onGenerateImage={generateImage}
        onMarkAsKnown={onMarkAsKnown}
        onAddToReview={onAddToReview}
        onPlayAudio={() => {}}
        onLookupTerm={(term, origin) =>
          handleAudiobookWordPress(
            term,
            currentSentenceContext || term,
            learningContextSegmentIndex ?? Math.max(0, activeSegmentIndex),
            term,
            origin,
          )
        }
        currentSentenceContext={currentSentenceContext}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
      />
    </SafeAreaView>
  );
}
