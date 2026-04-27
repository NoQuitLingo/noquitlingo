import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiPost, audiobookApi, podcastApi } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Audio } from "expo-av";
import { useCollocationLoader } from "@lumoralingo/shared";
import {
  trackEvent,
  trackScreenView,
} from "../../../src/utils/analyticsTracker";
import CollocationLevelSwitch from "../../../src/components/content/CollocationLevelSwitch";
import { BottomSafeActionBar } from "../../../src/components/ui/BottomSafeActionBar";
import { getApiBaseUrl } from "../../../src/lib/platform-init";
import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../../../src/lib/persistenceScope";
import {
  extractCustomWordbookHighlights,
  toCustomWordbookSet,
} from "../../../src/utils/customWordbook";
import {
  ChevronLeft,
  CircleAlert,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  SkipForward,
  Settings2,
  Trash2,
  Bookmark,
} from "lucide-react-native";
import { nativeWindFallbacks } from "../../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../src/styles/surfaces";
import { PodcastSessionTracker } from "../../../src/services/PodcastSessionTracker";

type UnifiedSourceType = "podcast" | "audiobook";

type SegmentItem = {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  segmentIndex: number;
};

type UnclearMark = {
  id: string;
  text: string;
  markTime: number;
};

type PodcastReviewUnclearMark = {
  sentence: string;
  sentence_index: number;
  source_id: string;
  marked_at_time: number;
  start_time: number;
  end_time: number;
  mark_count: number;
  jump_count: number;
  last_marked_at: string;
  auto_replay_count_used: number;
};

type StudyBasketItem = {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  segmentIndex: number;
};

type BookmarkedSentence = {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  segmentIndex: number;
};

const STORAGE_PREFIX = "mobile:unified-player";
const DEFAULT_UNCLEAR_REWIND_SECONDS = 2;
const DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS = 4;
const PODCAST_SESSION_HEARTBEAT_MS = 5000;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const formatSeconds = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const totalSeconds = Math.floor(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
};

const normalizeWordToken = (token: string) =>
  token.toLowerCase().replace(/^[^a-zA-Z']+|[^a-zA-Z']+$/g, "");

const renderHighlightedText = (text: string, highlights: Set<string>) => {
  if (!text.trim() || highlights.size === 0) {
    return text;
  }

  return text.split(/(\s+)/).map((part, index) => {
    const normalized = normalizeWordToken(part);
    if (!normalized || !highlights.has(normalized)) {
      return part;
    }

    return (
      <Text
        key={`${normalized}-${index}`}
        className="bg-accent-primary/10 text-text-primary"
      >
        {part}
      </Text>
    );
  });
};

const parseSegmentIndexFromId = (id: string) => {
  const parts = id.split("-");
  const index = Number(parts[parts.length - 1]);
  return Number.isFinite(index) ? Math.max(0, Math.floor(index)) : -1;
};

const normalizeAudioUrl = (audioUrl?: string | null): string | null => {
  if (!audioUrl) return null;
  if (audioUrl.startsWith("http://") || audioUrl.startsWith("https://")) {
    return audioUrl;
  }
  return `${getApiBaseUrl()}${audioUrl}`;
};

const parseStoredUnclearMarks = (raw: string | null): UnclearMark[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => ({
        id: String(item?.id || ""),
        text: String(item?.text || "").trim(),
        markTime: Number(item?.markTime || 0),
      }))
      .filter((item) => item.id && item.text && Number.isFinite(item.markTime));
  } catch {
    return [];
  }
};

const parseStoredStudyBasket = (raw: string | null): StudyBasketItem[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    if (parsed.every((item) => typeof item === "string")) {
      return (parsed as string[])
        .map((text, index) => ({
          id: `legacy-${index}-${text.slice(0, 10)}`,
          text: text.trim(),
          startTime: 0,
          endTime: 0,
          segmentIndex: -1,
        }))
        .filter((item) => item.text.length > 0);
    }

    return parsed
      .map((item) => ({
        id: String(item?.id || ""),
        text: String(item?.text || "").trim(),
        startTime: Number(item?.startTime || 0),
        endTime: Number(item?.endTime || 0),
        segmentIndex:
          typeof item?.segmentIndex === "number"
            ? item.segmentIndex
            : parseSegmentIndexFromId(String(item?.id || "")),
      }))
      .filter((item) => item.id && item.text);
  } catch {
    return [];
  }
};

const parseStoredBookmarks = (raw: string | null): BookmarkedSentence[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => ({
        id: String(item?.id || ""),
        text: String(item?.text || "").trim(),
        startTime: Number(item?.startTime || 0),
        endTime: Number(item?.endTime || 0),
        segmentIndex:
          typeof item?.segmentIndex === "number"
            ? item.segmentIndex
            : parseSegmentIndexFromId(String(item?.id || "")),
      }))
      .filter((item) => item.id && item.text);
  } catch {
    return [];
  }
};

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
  const [studyBasket, setStudyBasket] = useState<StudyBasketItem[]>([]);
  const [bookmarkedSentences, setBookmarkedSentences] = useState<
    BookmarkedSentence[]
  >([]);
  const [isAudioReady, setIsAudioReady] = useState(false);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [isAudioBuffering, setIsAudioBuffering] = useState(false);
  const [audioPositionMillis, setAudioPositionMillis] = useState(0);
  const [audioDurationMillis, setAudioDurationMillis] = useState(1);
  const [activeReplayInfo, setActiveReplayInfo] = useState<{
    targetId: string;
    remainingLoops: number;
    startSeconds: number;
    endSeconds: number;
  } | null>(null);

  const soundRef = useRef<Audio.Sound | null>(null);
  const replayTransitionRef = useRef(false);
  const podcastSessionTrackerRef = useRef<PodcastSessionTracker | null>(null);
  const podcastSessionStartInFlightRef = useRef(false);
  const podcastSessionFinalizedRef = useRef(false);
  const podcastWasPlayingRef = useRef(false);
  const audioPositionSecondsRef = useRef(0);
  const isAudioPlayingRef = useRef(false);

  const normalizedSourceType =
    sourceType === "podcast" || sourceType === "audiobook"
      ? (sourceType as UnifiedSourceType)
      : null;

  const storageScopeKey =
    normalizedSourceType && contentId
      ? `${normalizedSourceType}:${contentId}`
      : null;
  const [storageKeys, setStorageKeys] = useState<{
    unclear: string | null;
    basket: string | null;
    bookmarks: string | null;
  }>({
    unclear: null,
    basket: null,
    bookmarks: null,
  });
  const unclearStorageKey = storageKeys.unclear;
  const basketStorageKey = storageKeys.basket;
  const bookmarkStorageKey = storageKeys.bookmarks;

  const podcastSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.podcastSubtitleOffsetSeconds,
  );
  const audiobookSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.audiobookSubtitleOffsetSeconds,
  );
  const unclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.unclearMarkAutoReplayCount,
  );
  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel,
  );
  const focusListeningQuickMarkEnabled = useSettingsStore(
    (state) => state.focusListeningQuickMarkEnabled,
  );
  const focusListeningTranscriptRevealOnDemand = useSettingsStore(
    (state) => state.focusListeningTranscriptRevealOnDemand,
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
  const setCollocationDisplayLevel = useSettingsStore(
    (state) => state.setCollocationDisplayLevel,
  );
  const activeWordbookWords = useSettingsStore(
    (state) => state.activeWordbookWords,
  );

  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({ prefetchAhead: 10 });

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

  useEffect(() => {
    if (!normalizedSourceType || !contentId) return;
    trackScreenView("unified_player", {
      source_type: normalizedSourceType,
      content_id: contentId,
    });
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    let cancelled = false;

    if (!storageScopeKey) {
      setStorageKeys({ unclear: null, basket: null, bookmarks: null });
      return () => {
        cancelled = true;
      };
    }

    setStorageKeys({ unclear: null, basket: null, bookmarks: null });

    void (async () => {
      const legacyUnclearKey = `${STORAGE_PREFIX}:unclear:${storageScopeKey}`;
      const legacyBasketKey = `${STORAGE_PREFIX}:basket:${storageScopeKey}`;
      const legacyBookmarkKey = `${STORAGE_PREFIX}:bookmarks:${storageScopeKey}`;

      const [unclearKey, basketKey, bookmarkKey] = await Promise.all([
        resolveScopedPersistenceKey(
          `${STORAGE_PREFIX}:unclear`,
          storageScopeKey,
        ),
        resolveScopedPersistenceKey(`${STORAGE_PREFIX}:basket`, storageScopeKey),
        resolveScopedPersistenceKey(
          `${STORAGE_PREFIX}:bookmarks`,
          storageScopeKey,
        ),
      ]);

      await Promise.all([
        migrateLegacyStorageKey(unclearKey, legacyUnclearKey),
        migrateLegacyStorageKey(basketKey, legacyBasketKey),
        migrateLegacyStorageKey(bookmarkKey, legacyBookmarkKey),
      ]);

      if (cancelled) {
        return;
      }

      setStorageKeys({
        unclear: unclearKey,
        basket: basketKey,
        bookmarks: bookmarkKey,
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [storageScopeKey]);

  useEffect(() => {
    let cancelled = false;

    if (!unclearStorageKey || !basketStorageKey || !bookmarkStorageKey) {
      setUnclearMarks([]);
      setStudyBasket([]);
      setBookmarkedSentences([]);
      return;
    }

    void (async () => {
      const [storedUnclear, storedBasket, storedBookmarks] = await Promise.all([
        AsyncStorage.getItem(unclearStorageKey),
        AsyncStorage.getItem(basketStorageKey),
        AsyncStorage.getItem(bookmarkStorageKey),
      ]);
      if (cancelled) return;
      setUnclearMarks(parseStoredUnclearMarks(storedUnclear));
      setStudyBasket(parseStoredStudyBasket(storedBasket));
      setBookmarkedSentences(parseStoredBookmarks(storedBookmarks));
    })();

    return () => {
      cancelled = true;
    };
  }, [basketStorageKey, bookmarkStorageKey, unclearStorageKey]);

  useEffect(() => {
    if (!unclearStorageKey) return;
    void AsyncStorage.setItem(unclearStorageKey, JSON.stringify(unclearMarks));
  }, [unclearMarks, unclearStorageKey]);

  useEffect(() => {
    if (!basketStorageKey) return;
    void AsyncStorage.setItem(basketStorageKey, JSON.stringify(studyBasket));
  }, [basketStorageKey, studyBasket]);

  useEffect(() => {
    if (!bookmarkStorageKey) return;
    void AsyncStorage.setItem(
      bookmarkStorageKey,
      JSON.stringify(bookmarkedSentences),
    );
  }, [bookmarkStorageKey, bookmarkedSentences]);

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
          segmentIndex: index,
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
        segmentIndex: index,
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

  const playbackUrl = useMemo(() => {
    if (!normalizedSourceType || !contentId) return null;
    if (normalizedSourceType === "podcast") {
      return normalizeAudioUrl(podcastQuery.data?.audio_url);
    }

    const normalized = normalizeAudioUrl(audiobookQuery.data?.audio_url);
    if (normalized) return normalized;
    return `${getApiBaseUrl()}/api/content/audiobook/${encodeURIComponent(contentId)}/audio?track=0`;
  }, [
    audiobookQuery.data?.audio_url,
    contentId,
    normalizedSourceType,
    podcastQuery.data?.audio_url,
  ]);

  const currentAudioSeconds = audioPositionMillis / 1000;
  const totalAudioSeconds = audioDurationMillis / 1000;
  const playbackProgressPercent =
    audioDurationMillis > 0
      ? clamp((audioPositionMillis / audioDurationMillis) * 100, 0, 100)
      : 0;

  useEffect(() => {
    audioPositionSecondsRef.current = currentAudioSeconds;
  }, [currentAudioSeconds]);

  useEffect(() => {
    isAudioPlayingRef.current = isAudioPlaying;
  }, [isAudioPlaying]);

  const seekAudio = useCallback(
    async (seconds: number, reason: "manual" | "replay" = "manual") => {
      if (!soundRef.current) return;
      const maxMillis = Math.max(audioDurationMillis, 1);
      const nextMillis = clamp(seconds * 1000, 0, maxMillis);
      await soundRef.current.setPositionAsync(nextMillis);
      if (reason === "manual") {
        setActiveReplayInfo(null);
        trackEvent({
          event_name: "unified_player_seek",
          module: "player",
          action: "seek",
          source_type: normalizedSourceType || undefined,
          content_id: contentId,
          position_seconds: nextMillis / 1000,
        });
      }
    },
    [audioDurationMillis, contentId, normalizedSourceType],
  );

  const toggleAudioPlay = useCallback(async () => {
    if (!soundRef.current || !normalizedSourceType || !contentId) {
      return;
    }
    if (isAudioPlaying) {
      await soundRef.current.pauseAsync();
      trackEvent({
        event_name: "unified_player_pause",
        module: "player",
        action: "pause",
        source_type: normalizedSourceType,
        content_id: contentId,
        position_seconds: currentAudioSeconds,
      });
      return;
    }

    await soundRef.current.playAsync();
    trackEvent({
      event_name: "unified_player_play",
      module: "player",
      action: "play",
      source_type: normalizedSourceType,
      content_id: contentId,
      position_seconds: currentAudioSeconds,
    });
  }, [contentId, currentAudioSeconds, isAudioPlaying, normalizedSourceType]);

  useEffect(() => {
    let cancelled = false;

    const setupAudio = async () => {
      if (!normalizedSourceType || !contentId || !playbackUrl) {
        setIsAudioReady(false);
        setIsAudioBuffering(false);
        setActiveReplayInfo(null);
        return;
      }

      if (soundRef.current) {
        await soundRef.current.unloadAsync().catch(() => undefined);
        soundRef.current = null;
      }

      setIsAudioReady(false);
      setIsAudioBuffering(true);
      setAudioPositionMillis(0);
      setAudioDurationMillis(1);
      setIsAudioPlaying(false);

      try {
        const { sound } = await Audio.Sound.createAsync(
          { uri: playbackUrl },
          { shouldPlay: false, progressUpdateIntervalMillis: 200 },
          (status) => {
            if (!status.isLoaded) return;
            if (cancelled) return;
            setIsAudioPlaying(status.isPlaying);
            setIsAudioBuffering(status.isBuffering);
            setAudioPositionMillis(status.positionMillis);
            setAudioDurationMillis(status.durationMillis || 1);
          },
        );

        if (cancelled) {
          await sound.unloadAsync().catch(() => undefined);
          return;
        }

        soundRef.current = sound;
        setIsAudioReady(true);
        setIsAudioBuffering(false);
      } catch {
        if (cancelled) return;
        setIsAudioReady(false);
        setIsAudioBuffering(false);
      }
    };

    void setupAudio();

    return () => {
      cancelled = true;
      const sound = soundRef.current;
      soundRef.current = null;
      if (sound) {
        void sound.unloadAsync().catch(() => undefined);
      }
    };
  }, [contentId, normalizedSourceType, playbackUrl]);

  useEffect(() => {
    podcastSessionTrackerRef.current = null;
    podcastSessionStartInFlightRef.current = false;
    podcastSessionFinalizedRef.current = false;
    podcastWasPlayingRef.current = false;
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) return;
    const episodeId = Number(contentId);
    if (!Number.isFinite(episodeId) || episodeId <= 0) return;
    if (!isAudioPlaying) return;
    if (podcastSessionFinalizedRef.current) return;
    if (
      podcastSessionTrackerRef.current ||
      podcastSessionStartInFlightRef.current
    ) {
      return;
    }

    let cancelled = false;
    podcastSessionStartInFlightRef.current = true;
    const tracker = new PodcastSessionTracker({
      episodeId,
      listeningMode: "intensive",
      getSnapshot: () => ({
        positionSeconds: audioPositionSecondsRef.current || 0,
        playbackRate: 1,
        isPlaying: isAudioPlayingRef.current,
      }),
    });

    void tracker
      .start()
      .then(() => {
        if (cancelled) {
          void tracker.end(false).catch(() => undefined);
          return null;
        }
        podcastSessionTrackerRef.current = tracker;
        return tracker.ingest("manual");
      })
      .catch((sessionError) => {
        if (cancelled) return;
        console.warn(
          "[UnifiedPlayer] Failed to start podcast session:",
          sessionError,
        );
      })
      .finally(() => {
        podcastSessionStartInFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [contentId, isAudioPlaying, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) {
      podcastWasPlayingRef.current = isAudioPlaying;
      return;
    }

    const justPaused = podcastWasPlayingRef.current && !isAudioPlaying;
    podcastWasPlayingRef.current = isAudioPlaying;
    if (!justPaused || podcastSessionFinalizedRef.current) return;

    const tracker = podcastSessionTrackerRef.current;
    if (!tracker) return;
    void tracker.ingest("pause").catch((sessionError) => {
      console.warn(
        "[UnifiedPlayer] Failed to pause podcast session:",
        sessionError,
      );
    });
  }, [contentId, isAudioPlaying, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) return;

    const timer = setInterval(() => {
      if (!isAudioPlayingRef.current || podcastSessionFinalizedRef.current) {
        return;
      }
      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;
      void tracker.ingest("heartbeat").catch((sessionError) => {
        console.warn(
          "[UnifiedPlayer] Failed to heartbeat podcast session:",
          sessionError,
        );
      });
    }, PODCAST_SESSION_HEARTBEAT_MS);

    return () => {
      clearInterval(timer);
    };
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !contentId) return;
    if (podcastSessionFinalizedRef.current) return;
    if (totalAudioSeconds <= 1) return;

    const reachedEnd =
      currentAudioSeconds >= totalAudioSeconds - 0.5 && !isAudioPlaying;
    if (!reachedEnd) return;

    podcastSessionFinalizedRef.current = true;
    const tracker = podcastSessionTrackerRef.current;
    podcastSessionTrackerRef.current = null;
    void tracker?.end(true).catch((sessionError) => {
      console.warn(
        "[UnifiedPlayer] Failed to end podcast session:",
        sessionError,
      );
    });
  }, [
    contentId,
    currentAudioSeconds,
    isAudioPlaying,
    normalizedSourceType,
    totalAudioSeconds,
  ]);

  useEffect(() => {
    return () => {
      if (normalizedSourceType !== "podcast") return;
      if (podcastSessionFinalizedRef.current) return;
      const tracker = podcastSessionTrackerRef.current;
      podcastSessionTrackerRef.current = null;
      void tracker?.end(false).catch((sessionError) => {
        console.warn(
          "[UnifiedPlayer] Failed to close podcast session:",
          sessionError,
        );
      });
    };
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    if (!adjustedSegments.length) return;

    const visible = adjustedSegments
      .slice(0, 24)
      .map((segment) => segment.text)
      .filter((text) => text.trim().length > 0);
    const ahead = adjustedSegments
      .slice(24, 40)
      .map((segment) => segment.text)
      .filter((text) => text.trim().length > 0);

    if (visible.length) {
      void loadCollocations(visible);
    }
    if (ahead.length) {
      prefetchCollocations(ahead);
    }
  }, [adjustedSegments, loadCollocations, prefetchCollocations]);

  const collocationCountBySegmentId = useMemo(() => {
    const minDifficulty =
      collocationDisplayLevel === "basic"
        ? 3
        : collocationDisplayLevel === "core"
          ? 2
          : 1;

    const next: Record<string, number> = {};
    adjustedSegments.forEach((segment) => {
      const collocations = getCollocations(segment.text) || [];
      const filtered = collocations.filter((item: any) => {
        const difficulty = Number(item?.difficulty || 2);
        return difficulty >= minDifficulty;
      });
      next[segment.id] = filtered.length;
    });
    return next;
  }, [adjustedSegments, collocationDisplayLevel, getCollocations]);

  const activeWordbookSet = useMemo(
    () => toCustomWordbookSet(activeWordbookWords),
    [activeWordbookWords],
  );

  const activeWordbookHighlightsBySegmentId = useMemo(() => {
    if (activeWordbookSet.size === 0) {
      return {} as Record<string, Set<string>>;
    }

    const next: Record<string, Set<string>> = {};
    adjustedSegments.forEach((segment) => {
      next[segment.id] = extractCustomWordbookHighlights(
        segment.text,
        activeWordbookSet,
      );
    });
    return next;
  }, [activeWordbookSet, adjustedSegments]);

  const buildReviewPayload = useCallback(
    (item: { text: string; segmentIndex: number }) => ({
      source_id: `${normalizedSourceType}:${contentId}:${Math.max(0, item.segmentIndex)}`,
      sentence_index: Math.max(0, item.segmentIndex),
      sentence_text: item.text.trim(),
      difficulty_type: "vocabulary",
    }),
    [contentId, normalizedSourceType],
  );

  const addToReviewMutation = useMutation({
    mutationFn: (item: { text: string; segmentIndex: number }) => {
      const normalized = item.text.trim();
      if (!normalized) {
        throw new Error("Empty text");
      }
      return apiPost("/api/review/create", buildReviewPayload(item));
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

  const addCollectedToReviewMutation = useMutation({
    mutationFn: async () => {
      const bucket = new Map<string, StudyBasketItem | BookmarkedSentence>();

      studyBasket.forEach((item) => {
        bucket.set(item.id, item);
      });
      bookmarkedSentences.forEach((item) => {
        bucket.set(item.id, item);
      });

      if (bucket.size === 0) {
        throw new Error("No collected items");
      }

      for (const item of bucket.values()) {
        await apiPost("/api/review/create", buildReviewPayload(item));
      }

      return bucket.size;
    },
    onSuccess: (count) => {
      setStudyBasket([]);
      setBookmarkedSentences([]);
      trackEvent({
        event_name: "unified_player_batch_add_review",
        module: "player",
        action: "batch_add_review",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        count,
      });
      Alert.alert("Added", `Added ${count} collected item(s) to review.`);
    },
    onError: (mutationError) => {
      Alert.alert(
        "Failed",
        mutationError instanceof Error
          ? mutationError.message === "No collected items"
            ? "Collect a sentence or bookmark first."
            : mutationError.message
          : "Failed to add collected items to review.",
      );
    },
  });

  const enqueuePodcastReviewMutation = useMutation({
    mutationFn: async () => {
      if (normalizedSourceType !== "podcast" || !contentId) {
        throw new Error("Podcast review is only available for podcast episodes.");
      }
      if (unclearMarks.length === 0) {
        throw new Error("No unclear marks");
      }

      const unclearPayload: PodcastReviewUnclearMark[] = unclearMarks.map(
        (mark, index) => {
          const segment = findSegmentForMark(mark);
          const sentenceIndex = Math.max(
            0,
            segment?.segmentIndex ?? index,
          );
          const startTime = Math.max(0, segment?.startTime ?? mark.markTime);
          const endTime = Math.max(
            startTime,
            segment?.endTime ?? mark.markTime,
          );
          return {
            sentence: mark.text,
            sentence_index: sentenceIndex,
            source_id: `podcast:${contentId}:${sentenceIndex}`,
            marked_at_time: mark.markTime,
            start_time: startTime,
            end_time: endTime,
            mark_count: 1,
            jump_count: 0,
            last_marked_at: new Date().toISOString(),
            auto_replay_count_used: Math.max(0, unclearMarkAutoReplayCount),
          };
        },
      );

      return apiPost(
        `/api/content-review/podcast/${encodeURIComponent(String(contentId))}/enqueue`,
        { unclear_marks: unclearPayload },
      );
    },
    onSuccess: () => {
      trackEvent({
        event_name: "unified_player_enqueue_podcast_review",
        module: "player",
        action: "enqueue_podcast_review",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        count: unclearMarks.length,
      });
      Alert.alert("Added", "Episode added to Podcast Review.");
    },
    onError: (mutationError) => {
      Alert.alert(
        "Failed",
        mutationError instanceof Error
          ? mutationError.message === "No unclear marks"
            ? "Mark unclear moments first."
            : mutationError.message
          : "Failed to add episode to Podcast Review.",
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
      trackEvent({
        event_name: "unified_player_open_native",
        module: "player",
        action: "open_native",
        source_type: "podcast",
        content_id: contentId,
        position_seconds: startAtParam,
      });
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

    trackEvent({
      event_name: "unified_player_open_native",
      module: "player",
      action: "open_native",
      source_type: "audiobook",
      content_id: contentId,
      position_seconds: startAtParam,
    });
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
    setUnclearMarks((prev) => {
      const duplicate = prev.some(
        (mark) =>
          mark.text === selectedSegment.text &&
          Math.abs(mark.markTime - selectedSegment.startTime) < 0.1,
      );
      if (duplicate) {
        return prev;
      }
      return [
        ...prev,
        {
          id: markId,
          text: selectedSegment.text,
          markTime: selectedSegment.startTime,
        },
      ].sort((a, b) => a.markTime - b.markTime);
    });
    trackEvent({
      event_name: "unified_player_mark_unclear",
      module: "player",
      action: "mark_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: selectedSegment.startTime,
    });
  };

  const findSegmentForMark = useCallback(
    (mark: UnclearMark) => {
      const byTime = adjustedSegments.find(
        (segment) =>
          mark.markTime >= segment.startTime - 0.2 &&
          mark.markTime <= segment.endTime + 0.2,
      );
      if (byTime) return byTime;
      return (
        adjustedSegments.find((segment) => segment.text === mark.text) || null
      );
    },
    [adjustedSegments],
  );

  const startSegmentReplay = useCallback(
    async (segment: SegmentItem, targetId: string, offsetStart = true) => {
      const replayStart = offsetStart
        ? Math.max(0, segment.startTime - DEFAULT_UNCLEAR_REWIND_SECONDS)
        : Math.max(0, segment.startTime);
      const replayEnd = Math.max(
        replayStart + 0.3,
        segment.endTime || replayStart + DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS,
      );

      if (!soundRef.current) {
        openNativePlayer(replayStart);
        return;
      }

      const totalLoops = Math.max(1, unclearMarkAutoReplayCount + 1);
      setSelectedSegmentId(segment.id);
      setActiveReplayInfo({
        targetId,
        remainingLoops: totalLoops,
        startSeconds: replayStart,
        endSeconds: replayEnd,
      });

      await seekAudio(replayStart, "replay");
      await soundRef.current.playAsync();

      trackEvent({
        event_name: "unified_player_replay_start",
        module: "player",
        action: "replay_start",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        position_seconds: replayStart,
        attributes: {
          target_id: targetId,
          replay_end_seconds: replayEnd,
          total_loops: totalLoops,
        },
      });
    },
    [contentId, normalizedSourceType, seekAudio, unclearMarkAutoReplayCount],
  );

  useEffect(() => {
    if (!activeReplayInfo || !isAudioPlaying || replayTransitionRef.current) {
      return;
    }
    const replaySegment = adjustedSegments.find(
      (segment) => segment.id === activeReplayInfo.targetId,
    );
    if (!replaySegment) {
      setActiveReplayInfo(null);
      return;
    }

    const replayStart = activeReplayInfo.startSeconds;
    const replayEnd = activeReplayInfo.endSeconds;

    if (currentAudioSeconds < replayEnd - 0.05) {
      return;
    }

    replayTransitionRef.current = true;
    if (activeReplayInfo.remainingLoops > 1) {
      setActiveReplayInfo((prev) =>
        prev
          ? {
              ...prev,
              remainingLoops: prev.remainingLoops - 1,
            }
          : prev,
      );
      void seekAudio(replayStart, "replay").finally(() => {
        setTimeout(() => {
          replayTransitionRef.current = false;
        }, 120);
      });
      return;
    }

    setActiveReplayInfo(null);
    void soundRef.current
      ?.pauseAsync()
      .catch(() => undefined)
      .finally(() => {
        void seekAudio(replayStart, "replay").finally(() => {
          setTimeout(() => {
            replayTransitionRef.current = false;
          }, 120);
        });
      });
  }, [
    activeReplayInfo,
    adjustedSegments,
    currentAudioSeconds,
    isAudioPlaying,
    seekAudio,
  ]);

  const replayNextUnclear = async () => {
    if (unclearMarks.length === 0) {
      Alert.alert("No unclear marks", "Mark unclear moments first.");
      return;
    }

    const [nextMark, ...rest] = unclearMarks;
    setUnclearMarks([...rest, nextMark]);
    const targetSegment = findSegmentForMark(nextMark);

    trackEvent({
      event_name: "unified_player_replay_unclear",
      module: "player",
      action: "replay_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: nextMark.markTime,
    });

    if (!targetSegment) {
      openNativePlayer(
        Math.max(0, nextMark.markTime - DEFAULT_UNCLEAR_REWIND_SECONDS),
      );
      return;
    }
    await startSegmentReplay(targetSegment, targetSegment.id);
  };

  const removeUnclearMark = (markId: string) => {
    setUnclearMarks((prev) => prev.filter((mark) => mark.id !== markId));
    trackEvent({
      event_name: "unified_player_remove_unclear",
      module: "player",
      action: "remove_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      attributes: { mark_id: markId },
    });
  };

  const clearUnclearMarks = () => {
    setUnclearMarks([]);
    trackEvent({
      event_name: "unified_player_clear_unclear",
      module: "player",
      action: "clear_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
    });
  };

  const addSelectionToBasket = () => {
    if (!selectedSegment) {
      Alert.alert("No selection", "Select a sentence first.");
      return;
    }
    setStudyBasket((prev) => {
      if (prev.some((item) => item.id === selectedSegment.id)) {
        return prev;
      }
      return [
        ...prev,
        {
          id: selectedSegment.id,
          text: selectedSegment.text,
          startTime: selectedSegment.startTime,
          endTime: selectedSegment.endTime,
          segmentIndex: selectedSegment.segmentIndex,
        },
      ];
    });
    trackEvent({
      event_name: "unified_player_basket_add",
      module: "player",
      action: "basket_add",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: selectedSegment.startTime,
    });
  };

  const toggleSelectedBookmark = () => {
    if (!selectedSegment) {
      Alert.alert("No selection", "Select a sentence first.");
      return;
    }

    const exists = bookmarkedSentences.some(
      (item) => item.id === selectedSegment.id,
    );

    setBookmarkedSentences((prev) => {
      if (prev.some((item) => item.id === selectedSegment.id)) {
        return prev.filter((item) => item.id !== selectedSegment.id);
      }
      return [
        {
          id: selectedSegment.id,
          text: selectedSegment.text,
          startTime: selectedSegment.startTime,
          endTime: selectedSegment.endTime,
          segmentIndex: selectedSegment.segmentIndex,
        },
        ...prev,
      ];
    });

    trackEvent({
      event_name: "unified_player_bookmark_toggle",
      module: "player",
      action: exists ? "bookmark_remove" : "bookmark_add",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      position_seconds: selectedSegment.startTime,
      attributes: {
        segment_id: selectedSegment.id,
        segment_index: selectedSegment.segmentIndex,
      },
    });
  };

  const selectedSegmentBookmarked = selectedSegment
    ? bookmarkedSentences.some((item) => item.id === selectedSegment.id)
    : false;

  if (!normalizedSourceType || !contentId) {
    return (
      <SafeAreaView
        className="flex-1 bg-bg-base items-center justify-center px-6"
        style={surfaceStyles.page}
      >
        <Text className="text-accent-danger font-bold mb-3">
          Unsupported source
        </Text>
        <TouchableOpacity
          onPress={() => router.replace("/nav")}
          className="px-4 py-2 rounded-lg bg-bg-surface border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary">Back to Nav</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (loading) {
    return (
      <View
        className="flex-1 items-center justify-center bg-bg-base"
        style={surfaceStyles.page}
      >
        <ActivityIndicator size="large" color="#1b1f24" />
      </View>
    );
  }

  if (error) {
    return (
      <SafeAreaView
        className="flex-1 bg-bg-base items-center justify-center px-6"
        style={surfaceStyles.page}
      >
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
    <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-bg-surface"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft size={24} color="#4b5563" />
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

      <FlatList
        data={adjustedSegments}
        keyExtractor={(segment) => segment.id}
        className="flex-1"
        contentContainerStyle={{ padding: 16, paddingBottom: 130 }}
        ListHeaderComponent={
          <>
        <View
          className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Subtitle Offset
            </Text>
            <Settings2 size={14} color="#6b7280" />
          </View>
          <Text className="text-text-muted text-xs mb-3">
            Current: {subtitleOffsetSeconds >= 0 ? "+" : ""}
            {subtitleOffsetSeconds.toFixed(1)}s
          </Text>
          <View className="flex-row gap-2">
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              style={nativeWindFallbacks.borderDefault}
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
              style={nativeWindFallbacks.borderDefault}
              onPress={() => setSubtitleOffsetSeconds(0)}
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                Reset
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              style={nativeWindFallbacks.borderDefault}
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

        <View
          className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">Transport</Text>
            {activeReplayInfo ? (
              <Text className="text-accent-info text-xs uppercase font-bold">
                Replay x{Math.max(1, activeReplayInfo.remainingLoops)}
              </Text>
            ) : (
              <Text className="text-text-muted text-xs">In-shell playback</Text>
            )}
          </View>

          {isAudioReady ? (
            <>
              <View className="h-1.5 bg-bg-elevated rounded-full overflow-hidden mb-2">
                <View
                  className="h-full bg-accent-primary"
                  style={{ width: `${playbackProgressPercent}%` }}
                />
              </View>
              <View className="flex-row justify-between mb-3">
                <Text className="text-text-muted text-xs">
                  {formatSeconds(currentAudioSeconds)}
                </Text>
                <Text className="text-text-muted text-xs">
                  {formatSeconds(totalAudioSeconds)}
                </Text>
              </View>

              <View className="flex-row items-center justify-center gap-3">
                <TouchableOpacity
                  className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => void seekAudio(currentAudioSeconds - 10)}
                >
                  <SkipBack size={16} color="#4b5563" />
                </TouchableOpacity>
                <TouchableOpacity
                  className="w-12 h-12 rounded-full bg-accent-primary items-center justify-center"
                  onPress={() => void toggleAudioPlay()}
                  disabled={isAudioBuffering}
                >
                  {isAudioBuffering ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : isAudioPlaying ? (
                    <Pause size={18} color="#ffffff" />
                  ) : (
                    <Play size={18} color="#ffffff" />
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => void seekAudio(currentAudioSeconds + 10)}
                >
                  <SkipForward size={16} color="#4b5563" />
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <Text className="text-text-muted text-xs">
              Audio source unavailable here. Use native intensive player
              fallback.
            </Text>
          )}
        </View>

        <View
          className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Focus + Unclear
            </Text>
            <View className="items-end">
              <Text className="text-text-muted text-xs">
                Replay x{Math.max(0, unclearMarkAutoReplayCount)}
              </Text>
              <Text className="text-text-muted text-[10px] uppercase">
                Quick mark {focusListeningQuickMarkEnabled ? "on" : "off"}
              </Text>
            </View>
          </View>
          <View className="flex-row flex-wrap gap-2 mb-3">
            {focusListeningQuickMarkEnabled ? (
              <TouchableOpacity
                className="px-3 py-2 rounded-lg bg-accent-warning/10 border border-accent-warning/30"
                style={nativeWindFallbacks.warningSoft}
                onPress={markUnclear}
              >
                <Text className="text-accent-warning text-xs font-bold uppercase">
                  Mark Unclear
                </Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-accent-info/10 border border-accent-info/30"
              style={nativeWindFallbacks.infoSoft}
              onPress={async () => {
                if (!selectedSegment) {
                  Alert.alert("No selection", "Select a sentence first.");
                  return;
                }
                await startSegmentReplay(
                  selectedSegment,
                  selectedSegment.id,
                  false,
                );
              }}
            >
              <View className="flex-row items-center">
                <Repeat size={12} color="#3B82F6" />
                <Text className="text-accent-info text-xs font-bold uppercase ml-1">
                  Focus Replay
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              style={nativeWindFallbacks.borderDefault}
              onPress={replayNextUnclear}
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                Replay Next
              </Text>
            </TouchableOpacity>
            {normalizedSourceType === "podcast" && unclearMarks.length > 0 ? (
              <TouchableOpacity
                className="px-3 py-2 rounded-lg bg-accent-primary/10 border border-accent-primary/30"
                style={nativeWindFallbacks.primarySoft}
                disabled={enqueuePodcastReviewMutation.isPending}
                onPress={() => enqueuePodcastReviewMutation.mutate()}
              >
                <Text className="text-accent-primary text-xs font-bold uppercase">
                  Add To Podcast Review
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {!focusListeningQuickMarkEnabled ? (
            <Text className="text-text-muted text-xs mb-3">
              Quick mark is disabled in Settings. Replay controls remain
              available.
            </Text>
          ) : null}

          <View className="flex-row items-center gap-2">
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
              style={nativeWindFallbacks.borderDefault}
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
              style={nativeWindFallbacks.borderDefault}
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
            <View
              className="mt-3 border-t border-border-default pt-3"
              style={nativeWindFallbacks.borderTopDefault}
            >
              <View className="flex-row items-center justify-between mb-2">
                <Text className="text-text-muted text-[10px] uppercase font-bold">
                  Queue persists for this content
                </Text>
                <TouchableOpacity
                  className="px-2 py-1 rounded border border-border-default bg-bg-elevated"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={clearUnclearMarks}
                >
                  <Text className="text-text-secondary text-[10px] uppercase font-bold">
                    Clear
                  </Text>
                </TouchableOpacity>
              </View>
              {unclearMarks.map((mark) => (
                <View
                  key={mark.id}
                  className="mb-2 bg-bg-elevated border border-border-default rounded-lg p-2.5"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-muted text-[10px] mb-0.5">
                    {Math.floor(mark.markTime)}s
                  </Text>
                  <Text
                    className="text-text-secondary text-xs"
                    numberOfLines={2}
                  >
                    {mark.text}
                  </Text>
                  <View className="flex-row flex-wrap gap-2 mt-2">
                    <TouchableOpacity
                      className="px-2.5 py-1.5 rounded bg-accent-info/10 border border-accent-info/30"
                      style={nativeWindFallbacks.infoSoft}
                      onPress={async () => {
                        const target = findSegmentForMark(mark);
                        if (!target) {
                          openNativePlayer(
                            Math.max(
                              0,
                              mark.markTime - DEFAULT_UNCLEAR_REWIND_SECONDS,
                            ),
                          );
                          return;
                        }
                        await startSegmentReplay(target, target.id);
                      }}
                    >
                      <Text className="text-accent-info text-[10px] font-bold uppercase">
                        Replay
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      className="px-2.5 py-1.5 rounded bg-bg-base border border-border-default"
                      style={nativeWindFallbacks.borderDefault}
                      onPress={() => removeUnclearMark(mark.id)}
                    >
                      <Text className="text-text-secondary text-[10px] font-bold uppercase">
                        Remove
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        <View
          className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Collocations
            </Text>
            <Text className="text-text-muted text-xs uppercase">
              {collocationDisplayLevel}
            </Text>
          </View>
          <CollocationLevelSwitch
            value={collocationDisplayLevel}
            onChange={setCollocationDisplayLevel}
          />
          <Text className="text-text-muted text-xs mt-3">
            Applies level filtering to transcript collocation signals.
          </Text>
        </View>

        <View
          className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Study Basket
            </Text>
            <Text className="text-text-muted text-xs">
              {studyBasket.length} items
            </Text>
          </View>
          <View className="flex-row flex-wrap gap-2 mb-3">
            <TouchableOpacity
              className="px-3 py-2 rounded-lg bg-accent-primary/10 border border-accent-primary/30"
              style={nativeWindFallbacks.primarySoft}
              onPress={addSelectionToBasket}
            >
              <View className="flex-row items-center">
                <Plus size={12} color="#1b1f24" />
                <Text className="text-accent-primary text-xs font-bold uppercase ml-1">
                  Add Selection
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              className={`px-3 py-2 rounded-lg border ${
                selectedSegmentBookmarked
                  ? "bg-accent-info/10 border-accent-info/30"
                  : "bg-bg-elevated border-border-default"
              }`}
              style={
                selectedSegmentBookmarked
                  ? nativeWindFallbacks.infoSoft
                  : nativeWindFallbacks.borderDefault
              }
              onPress={toggleSelectedBookmark}
            >
              <View className="flex-row items-center">
                <Bookmark
                  size={12}
                  color={selectedSegmentBookmarked ? "#3B82F6" : "#4b5563"}
                />
                <Text
                  className={`text-xs font-bold uppercase ml-1 ${
                    selectedSegmentBookmarked
                      ? "text-accent-info"
                      : "text-text-secondary"
                  }`}
                >
                  {selectedSegmentBookmarked ? "Saved" : "Save Sentence"}
                </Text>
              </View>
            </TouchableOpacity>
            {studyBasket.length > 0 || bookmarkedSentences.length > 0 ? (
              <TouchableOpacity
                className="px-3 py-2 rounded-lg bg-accent-info/10 border border-accent-info/30"
                style={nativeWindFallbacks.infoSoft}
                disabled={addCollectedToReviewMutation.isPending}
                onPress={() => addCollectedToReviewMutation.mutate()}
              >
                <Text className="text-accent-info text-xs font-bold uppercase">
                  Add All To Review
                </Text>
              </TouchableOpacity>
            ) : null}
            {studyBasket.length > 0 ? (
              <TouchableOpacity
                className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
                style={nativeWindFallbacks.borderDefault}
                onPress={() => setStudyBasket([])}
              >
                <Text className="text-text-secondary text-xs font-bold uppercase">
                  Clear Basket
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {studyBasket.map((item) => (
            <View
              key={item.id}
              className="mb-2 bg-bg-elevated border border-border-default rounded-lg p-2.5"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted text-[10px] mb-1">
                {Math.floor(item.startTime)}s - {Math.floor(item.endTime)}s
              </Text>
              <Text
                className="text-text-secondary text-xs mb-2"
                numberOfLines={2}
              >
                {renderHighlightedText(
                  item.text,
                  extractCustomWordbookHighlights(item.text, activeWordbookSet),
                )}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-accent-info/10 border border-accent-info/30"
                  style={nativeWindFallbacks.infoSoft}
                  disabled={addToReviewMutation.isPending}
                  onPress={() =>
                    addToReviewMutation.mutate({
                      text: item.text,
                      segmentIndex: item.segmentIndex,
                    })
                  }
                >
                  <Text className="text-accent-info text-[10px] font-bold uppercase">
                    Add to Review
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-accent-primary/10 border border-accent-primary/30"
                  style={nativeWindFallbacks.primarySoft}
                  onPress={() => openNativePlayer(item.startTime)}
                >
                  <Text className="text-accent-primary text-[10px] font-bold uppercase">
                    Focus
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-bg-base border border-border-default"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    setStudyBasket((prev) =>
                      prev.filter((entry) => entry.id !== item.id),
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

        <View
          className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Saved Sentences
            </Text>
            <Text className="text-text-muted text-xs">
              {bookmarkedSentences.length} items
            </Text>
          </View>
          <Text className="text-text-muted text-xs mb-3">
            Keep important transcript lines for later review.
          </Text>
          {bookmarkedSentences.length === 0 ? (
            <Text className="text-text-muted text-sm">
              Save a selected sentence to keep it across re-entry.
            </Text>
          ) : null}
          {bookmarkedSentences.map((item) => (
            <View
              key={item.id}
              className="mb-2 bg-bg-elevated border border-border-default rounded-lg p-2.5"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted text-[10px] mb-1">
                {Math.floor(item.startTime)}s - {Math.floor(item.endTime)}s
              </Text>
              <Text
                className="text-text-secondary text-xs mb-2"
                numberOfLines={2}
              >
                {renderHighlightedText(
                  item.text,
                  extractCustomWordbookHighlights(item.text, activeWordbookSet),
                )}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-accent-info/10 border border-accent-info/30"
                  style={nativeWindFallbacks.infoSoft}
                  disabled={addToReviewMutation.isPending}
                  onPress={() =>
                    addToReviewMutation.mutate({
                      text: item.text,
                      segmentIndex: item.segmentIndex,
                    })
                  }
                >
                  <Text className="text-accent-info text-[10px] font-bold uppercase">
                    Add to Review
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-accent-primary/10 border border-accent-primary/30"
                  style={nativeWindFallbacks.primarySoft}
                  onPress={() => openNativePlayer(item.startTime)}
                >
                  <Text className="text-accent-primary text-[10px] font-bold uppercase">
                    Focus
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-bg-base border border-border-default"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    setBookmarkedSentences((prev) =>
                      prev.filter((entry) => entry.id !== item.id),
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

        <View
          className="bg-bg-surface border border-border-default rounded-xl p-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-primary font-semibold">
              Transcript Segments
            </Text>
            <Text className="text-text-muted text-[10px] uppercase">
              Reveal{" "}
              {focusListeningTranscriptRevealOnDemand ? "on tap" : "always"}
            </Text>
          </View>
          {activeWordbookWords.length > 0 ? (
            <Text className="text-text-muted text-xs mb-3">
              Shared wordbook highlights active for {activeWordbookWords.length}{" "}
              words.
            </Text>
          ) : null}
          {focusListeningTranscriptRevealOnDemand ? (
            <Text className="text-text-muted text-xs mb-3">
              Tap a sentence to reveal it and use quick actions without exposing
              the full transcript at once.
            </Text>
          ) : null}
        </View>
          </>
        }
        ListEmptyComponent={
          <Text className="text-text-muted text-sm px-3 pb-3">
            No segments available.
          </Text>
        }
        renderItem={({ item: segment }) => {
          const selected = segment.id === selectedSegmentId;
          const wordbookHighlights =
            activeWordbookHighlightsBySegmentId[segment.id] ||
            new Set<string>();
          return (
            <TouchableOpacity
              className={`mb-2 p-3 rounded-lg border ${
                selected
                  ? "bg-accent-primary/10 border-accent-primary/40"
                  : "bg-bg-elevated border-border-default"
              }`}
              style={
                selected
                  ? nativeWindFallbacks.primarySelected
                  : nativeWindFallbacks.borderDefault
              }
              onPress={() => setSelectedSegmentId(segment.id)}
            >
              <Text className="text-text-muted text-[10px] mb-1">
                {Math.floor(segment.startTime)}s - {Math.floor(segment.endTime)}s
              </Text>
              {(collocationCountBySegmentId[segment.id] || 0) > 0 ? (
                <Text className="text-accent-info text-[10px] mb-1 uppercase font-bold">
                  {collocationCountBySegmentId[segment.id]} collocation
                  {collocationCountBySegmentId[segment.id] > 1 ? "s" : ""}
                </Text>
              ) : null}
              {wordbookHighlights.size > 0 ? (
                <Text className="text-accent-primary text-[10px] mb-1 uppercase font-bold">
                  {wordbookHighlights.size} wordbook match
                  {wordbookHighlights.size > 1 ? "es" : ""}
                </Text>
              ) : null}
              {focusListeningTranscriptRevealOnDemand && !selected ? (
                <Text className="text-text-muted text-sm italic">
                  Hidden until selected
                </Text>
              ) : (
                <Text className="text-text-secondary text-sm">
                  {renderHighlightedText(segment.text, wordbookHighlights)}
                </Text>
              )}
            </TouchableOpacity>
          );
        }}
      />

      <BottomSafeActionBar>
        <TouchableOpacity
          className="w-full rounded-xl bg-accent-primary/15 border border-accent-primary/30 py-3 items-center"
          style={nativeWindFallbacks.primaryStrong}
          onPress={() => openNativePlayer(selectedSegment?.startTime)}
        >
          <Text className="text-accent-primary font-bold uppercase text-xs">
            Open Native Intensive Player
          </Text>
        </TouchableOpacity>
      </BottomSafeActionBar>
    </SafeAreaView>
  );
}
