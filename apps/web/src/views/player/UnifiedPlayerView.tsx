/**
 * Unified Audio Player View
 *
 * Renders time-aligned audio content for both Podcast (with transcription)
 * and Audiobook sources using the shared AudioContentRenderer.
 */

import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useLayoutEffect,
} from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Loader2,
  AlertCircle,
  ListChecks,
  Trash2,
  Plus,
  SlidersHorizontal,
  Keyboard,
} from "lucide-react";
import * as podcastApi from "../../api/podcast";
import { apiPut } from "../../api/auth";
import { getUnfamiliarItems } from "../../api/client";
import { getContentPlayerBundle } from "../../api/contentPlayer";
import {
  getAudiobookProgress,
  saveAudiobookProgress,
} from "../../api/audiobook";
import {
  savePositionLocal,
  getLatestPosition,
} from "../../utils/localProgress";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import { useGlobalState } from "../../context/GlobalContext";
import {
  useAudioPlayer,
  useCollocationLoader,
  useWordExplainer,
} from "@lumoralingo/shared";
import CollocationDifficultySwitch from "../../components/content/shared/CollocationDifficultySwitch";
import { filterCollocationsByLevel } from "../../components/content/shared/collocationDifficulty";
import type {
  Collocation,
  ContentBlock,
  ContentBundle,
} from "../../components/content/types";

// Import the component directly (not the class)
import { AudioPlayerUI } from "../../components/content/renderers/AudioContentRenderer";
import WordInspector from "../../components/reading/WordInspector";
import { useToast } from "../../components/ui/Toast";
import { useStudyBasket } from "./useStudyBasket";
import {
  formatSubtitleOffset,
  SUBTITLE_OFFSET_STEP_SECONDS,
  useSubtitleOffset,
} from "./useSubtitleOffset";
import { resolvePodcastAudioSource } from "./podcastAudioSource";
import { sortUnclearMarks } from "./unclearMarks";
import { mergePodcastResumePosition } from "./podcastResumePosition";
import { PodcastSessionTracker } from "../../context/podcast/PodcastSessionTracker";
import {
  playAuthenticatedTts,
  stopAndReleaseTts,
  type TtsPlaybackHandle,
} from "../../utils/ttsAudio";
import {
  clampReplayCount,
  createReplayTask,
  isOutsideReplayWindow,
  tickReplayTask,
  type ReplayTask,
} from "./focusReplayController";
import {
  DEFAULT_FOCUS_CUE_DURATION_MS,
  DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS,
  getFocusReplayLeadInMs,
} from "./focusReplayLeadIn";
import {
  DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
  resolveUnclearMarkReplaySelection,
} from "./focusMarking";
import {
  extractCustomWordbookHighlights,
  toCustomWordbookSet,
} from "../../utils/customWordbook";
import { applyTemporaryPageIcons } from "../../utils/pageIcon";

interface AudioSegment {
  index: number;
  text: string;
  sentences: string[];
  startTime: number;
  endTime: number;
}

interface QuickJumpTarget {
  id: string;
  label: string;
  word: string;
  sentence: string;
  isCollocation: boolean;
  element: HTMLElement;
}

interface QuickJumpBadge {
  id: string;
  label: string;
  x: number;
  y: number;
  isSelected: boolean;
  isCollocation: boolean;
}

// Exclude "k" to avoid visual/mental conflict with Shift+K lookup shortcut.
const QUICK_JUMP_CHARS = "asdfghjlqwertyuiopzxcvbnm";
const PODCAST_INTENSIVE_IDLE_MS = 60_000;

const buildQuickJumpLabels = (count: number): string[] => {
  if (count <= 0) return [];
  const chars = QUICK_JUMP_CHARS.split("");
  const labels: string[] = [];

  for (let i = 0; i < chars.length && labels.length < count; i++) {
    labels.push(chars[i]);
  }

  if (labels.length >= count) {
    return labels;
  }

  for (let i = 0; i < chars.length && labels.length < count; i++) {
    for (let j = 0; j < chars.length && labels.length < count; j++) {
      labels.push(`${chars[i]}${chars[j]}`);
    }
  }

  return labels.slice(0, count);
};

const areBadgeRectsOverlapping = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => {
  return !(
    a.x + a.w <= b.x ||
    b.x + b.w <= a.x ||
    a.y + a.h <= b.y ||
    b.y + b.h <= a.y
  );
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();

  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    Boolean(target.closest("[contenteditable='true']"))
  );
};

export default function UnifiedPlayerView() {
  const { sourceType, contentId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [bundle, setBundle] = useState<ContentBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [globalStudyWordSet, setGlobalStudyWordSet] = useState<Set<string>>(
    new Set(),
  );
  const [globalStudyPhraseSet, setGlobalStudyPhraseSet] = useState<Set<string>>(
    new Set(),
  );
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();

  // Audio Player State Tracking
  const wasPlayingRef = useRef(false);
  const prevSelectedWordRef = useRef<string | null>(null);
  const lastCollocationBucketRef = useRef<number | null>(null);
  const podcastSessionIdRef = useRef<number | null>(null);
  const podcastSessionTrackerRef = useRef<PodcastSessionTracker | null>(null);
  const [podcastSessionId, setPodcastSessionId] = useState<number | null>(null);
  const podcastActiveSecondsRef = useRef(0);
  const podcastActiveLastTickMsRef = useRef(0);
  const podcastActiveIdleUntilMsRef = useRef(0);
  const podcastLastPositionRef = useRef<number>(0);
  const podcastFinalizedRef = useRef(false);
  const podcastCurrentTimeRef = useRef(0);
  const podcastIsPlayingRef = useRef(false);
  const podcastPlaybackRateRef = useRef(1);
  const podcastSessionWasPlayingRef = useRef(false);
  const initialSeekAppliedRef = useRef<string | null>(null);
  const prevIsPlayingRef = useRef(false);

  // Collocation loader for phrase highlighting
  const { getCollocations, loadCollocations } = useCollocationLoader({
    prefetchAhead: 3,
  });

  // Word explanation
  const {
    selectedWord,
    isPhrase,
    inspectorData,
    isInspecting,
    contextExplanation,
    isExplaining,
    explainStyle,
    currentSentenceContext,
    handleWordClick: hookHandleWordClick,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    generateImage,
  } = useWordExplainer();
  const { addToast } = useToast();
  const {
    lookupItems,
    bookmarkedSentences,
    unclearMarks,
    isAddingToReview,
    trackLookup,
    trackUnclearMark,
    toggleSentenceBookmark,
    removeLookupItem,
    removeBookmarkedSentence,
    removeUnclearMark,
    addAllToReviewQueue,
  } = useStudyBasket({
    sourceType,
    contentId,
    addToast,
  });
  const [showStudySidebarDesktop, setShowStudySidebarDesktop] = useState(false);
  const [showStudySidebarMobile, setShowStudySidebarMobile] = useState(false);
  const wasPlayingBeforeBasketRef = useRef(false);
  const [lastJumpPosition, setLastJumpPosition] = useState<{
    time: number;
    segmentIndex: number;
  } | null>(null);
  const [quickJumpActive, setQuickJumpActive] = useState(false);
  const [quickJumpTargets, setQuickJumpTargets] = useState<QuickJumpTarget[]>(
    [],
  );
  const [quickJumpIndex, setQuickJumpIndex] = useState(0);
  const [quickJumpInput, setQuickJumpInput] = useState("");
  const [quickJumpBadges, setQuickJumpBadges] = useState<QuickJumpBadge[]>([]);
  const [showHotkeyHelp, setShowHotkeyHelp] = useState(false);
  const [showSessionSettings, setShowSessionSettings] = useState(false);
  const [focusListening, setFocusListening] = useState(
    sourceType === "podcast",
  );
  const [focusReplayTask, setFocusReplayTask] = useState<ReplayTask | null>(
    null,
  );
  const [focusReplayNotice, setFocusReplayNotice] = useState<string | null>(
    null,
  );
  const [revealedUnclearKeys, setRevealedUnclearKeys] = useState<Set<string>>(
    new Set(),
  );
  const { subtitleOffsetSeconds, adjustSubtitleOffset, resetSubtitleOffset } =
    useSubtitleOffset({
      sourceType,
      contentId,
    });
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const inspectorAudioRef = useRef<TtsPlaybackHandle | null>(null);
  const focusReplayCueContextRef = useRef<AudioContext | null>(null);
  const focusReplayStartTimerRef = useRef<number | null>(null);
  const focusReplayStartTokenRef = useRef(0);
  const quickJumpStyledElementsRef = useRef<HTMLElement[]>([]);
  const quickJumpResumePlaybackRef = useRef(false);
  const sentenceNavIndexRef = useRef<number | null>(null);
  const lastSentenceNavAtRef = useRef(0);
  const quickJumpInputRef = useRef("");
  const loadContentRef = useRef<() => Promise<void>>(async () => {});
  const focusReplayGuardUntilMsRef = useRef(0);
  const focusReplayPrevPlayingRef = useRef(false);

  const audiobookTrackIndex = useMemo(() => {
    if (sourceType !== "audiobook") return 0;
    const raw = Number(searchParams.get("track") || 0);
    return Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
  }, [sourceType, searchParams]);

  const focusQuickMarkEnabled = settings.focusListeningQuickMarkEnabled ?? true;
  const focusTranscriptRevealOnDemand =
    settings.focusListeningTranscriptRevealOnDemand ?? true;
  const unclearAutoReplayCount = clampReplayCount(
    Number(settings.unclearMarkAutoReplayCount ?? 2),
  );

  const sortedUnclearMarks = useMemo(
    () => sortUnclearMarks(unclearMarks),
    [unclearMarks],
  );

  const clearPendingFocusReplayStart = useCallback(() => {
    focusReplayStartTokenRef.current += 1;
    if (focusReplayStartTimerRef.current != null) {
      window.clearTimeout(focusReplayStartTimerRef.current);
      focusReplayStartTimerRef.current = null;
    }
  }, []);

  const cancelFocusReplayFlow = useCallback(() => {
    clearPendingFocusReplayStart();
    setFocusReplayTask(null);
  }, [clearPendingFocusReplayStart]);

  const playFocusReplayCue = useCallback(async () => {
    const AudioCtxCtor =
      (
        window as unknown as {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        }
      ).AudioContext ??
      (
        window as unknown as {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        }
      ).webkitAudioContext;

    if (AudioCtxCtor) {
      try {
        let ctx = focusReplayCueContextRef.current;
        const maybeInterruptedState =
          (
            ctx as
              | (AudioContext & { state: AudioContextState | "interrupted" })
              | null
          )?.state || "suspended";
        if (
          !ctx ||
          maybeInterruptedState === "closed" ||
          maybeInterruptedState === "interrupted"
        ) {
          ctx = new AudioCtxCtor();
          focusReplayCueContextRef.current = ctx;
        }
        if (ctx.state === "suspended") {
          await ctx.resume();
        }

        const now = ctx.currentTime;
        const first = ctx.createOscillator();
        const second = ctx.createOscillator();
        const gainNode = ctx.createGain();
        first.type = "triangle";
        second.type = "sine";
        first.frequency.setValueAtTime(920, now);
        second.frequency.setValueAtTime(620, now + 0.08);
        gainNode.gain.setValueAtTime(0.0001, now);
        gainNode.gain.exponentialRampToValueAtTime(0.2, now + 0.015);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
        first.connect(gainNode);
        second.connect(gainNode);
        gainNode.connect(ctx.destination);
        first.start(now);
        first.stop(now + 0.1);
        second.start(now + 0.08);
        second.stop(now + 0.18);
      } catch (error) {
        console.warn("[UnifiedPlayer] Focus replay cue failed:", error);
      }
    }

    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, DEFAULT_FOCUS_CUE_DURATION_MS);
    });
  }, []);

  useEffect(() => {
    void loadContentRef.current();
  }, [sourceType, contentId, audiobookTrackIndex]);

  // Lock document scroll – prevents mobile browser address bar
  // show/hide gesture from moving the entire page
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const origHtml = html.style.overflow;
    const origBody = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = origHtml;
      body.style.overflow = origBody;
    };
  }, []);

  useEffect(() => {
    quickJumpInputRef.current = quickJumpInput;
  }, [quickJumpInput]);

  useEffect(() => {
    setShowStudySidebarMobile(false);
    setShowSessionSettings(false);
    wasPlayingBeforeBasketRef.current = false;
    setLastJumpPosition(null);
    setFocusListening(sourceType === "podcast");
    cancelFocusReplayFlow();
    setFocusReplayNotice(null);
    setRevealedUnclearKeys(new Set());
  }, [sourceType, contentId, cancelFocusReplayFlow]);

  useEffect(() => {
    return () => {
      clearPendingFocusReplayStart();
      const ctx = focusReplayCueContextRef.current;
      focusReplayCueContextRef.current = null;
      if (ctx) {
        void ctx.close();
      }
    };
  }, [clearPendingFocusReplayStart]);

  useEffect(() => {
    let cancelled = false;
    setSessionKnownWords(new Set());

    void getUnfamiliarItems("all", "recent", 500, 0)
      .then((response) => {
        if (cancelled) return;
        const nextWords = new Set<string>();
        const nextPhrases = new Set<string>();

        (response.items || []).forEach((item) => {
          const normalized = (item.text || "").toLowerCase().trim();
          if (!normalized) return;
          if (item.item_type === "phrase" || normalized.includes(" ")) {
            nextPhrases.add(normalized);
            return;
          }
          nextWords.add(normalized);
        });

        setGlobalStudyWordSet(nextWords);
        setGlobalStudyPhraseSet(nextPhrases);
      })
      .catch((fetchError) => {
        if (cancelled) return;
        console.error(
          "[UnifiedPlayer] Failed to load global highlights:",
          fetchError,
        );
        setGlobalStudyWordSet(new Set());
        setGlobalStudyPhraseSet(new Set());
      });

    return () => {
      cancelled = true;
    };
  }, [sourceType, contentId]);

  const getSentenceText = useCallback((segment: AudioSegment) => {
    return segment.sentences[0] || segment.text || "";
  }, []);

  const markPodcastInteraction = useCallback(() => {
    if (sourceType !== "podcast") return;
    const now = Date.now();
    podcastActiveIdleUntilMsRef.current = Math.max(
      podcastActiveIdleUntilMsRef.current,
      now + PODCAST_INTENSIVE_IDLE_MS,
    );
    if (podcastActiveLastTickMsRef.current <= 0) {
      podcastActiveLastTickMsRef.current = now;
    }
  }, [sourceType]);

  const accumulatePodcastActiveSeconds = useCallback((now = Date.now()) => {
    const last = podcastActiveLastTickMsRef.current || now;
    const elapsedMs = Math.max(0, now - last);
    podcastActiveLastTickMsRef.current = now;

    if (!document.hidden && now <= podcastActiveIdleUntilMsRef.current) {
      podcastActiveSecondsRef.current += elapsedMs / 1000;
    }

    return podcastActiveSecondsRef.current;
  }, []);

  const buildSourceId = useCallback(
    (sentenceIndex: number) => {
      const source = sourceType === "podcast" ? "podcast" : "audiobook";
      const itemId =
        sourceType === "podcast"
          ? String(bundle?.metadata?.episode_id || contentId || "")
          : String(contentId || "");
      return `${source}:${itemId}:${sentenceIndex}`;
    },
    [sourceType, bundle?.metadata?.episode_id, contentId],
  );

  const getSentenceKey = useCallback(
    (segment: AudioSegment) => {
      return `${segment.index}:${getSentenceText(segment)}`;
    },
    [getSentenceText],
  );

  const handleToggleSentenceBookmark = useCallback(
    (segment: AudioSegment) => {
      markPodcastInteraction();
      const sentence = getSentenceText(segment).trim();
      if (!sentence) return;

      toggleSentenceBookmark({
        key: getSentenceKey(segment),
        sentence,
        sentenceIndex: segment.index,
        sourceId: buildSourceId(segment.index),
      });
    },
    [
      buildSourceId,
      getSentenceKey,
      getSentenceText,
      markPodcastInteraction,
      toggleSentenceBookmark,
    ],
  );

  async function loadContent() {
    if (!sourceType || !contentId) {
      setError("Invalid player route parameters");
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const params = new URLSearchParams();
      if (sourceType === "audiobook") {
        // Track parameter for audiobooks
        params.set("track", String(audiobookTrackIndex));
      }

      const data = (await getContentPlayerBundle(
        sourceType,
        contentId,
        params,
      )) as ContentBundle;

      if (sourceType === "podcast") {
        const episodeId = Number(contentId);
        if (Number.isFinite(episodeId) && episodeId > 0) {
          try {
            const latest = await getLatestPosition(episodeId);
            const serverPosition = Number(data.metadata?.current_position || 0);
            const mergedPosition = Math.max(
              serverPosition,
              latest.position || 0,
            );
            data.metadata = {
              ...(data.metadata || {}),
              current_position: mergedPosition,
              is_finished: Boolean(
                data.metadata?.is_finished || latest.isFinished,
              ),
            };
          } catch (progressError) {
            console.warn(
              "[UnifiedPlayer] Failed to load latest podcast position:",
              progressError,
            );
          }
        }
      }

      if (sourceType === "audiobook") {
        try {
          const progress = (await getAudiobookProgress(
            String(contentId || ""),
          )) as {
            track_index?: number;
            position_seconds?: number;
          };
          const storedTrack = Math.max(0, Number(progress.track_index || 0));
          if (storedTrack === audiobookTrackIndex) {
            data.metadata = {
              ...(data.metadata || {}),
              current_position: Math.max(
                0,
                Number(progress.position_seconds || 0),
              ),
            };
          }
        } catch (progressError) {
          console.warn(
            "[UnifiedPlayer] Failed to load audiobook progress:",
            progressError,
          );
        }
      }

      if (sourceType === "podcast" && data.audio_url) {
        const episodeId = Number(contentId);
        const resolvedAudio = await resolvePodcastAudioSource(
          episodeId,
          data.audio_url,
        );
        data.audio_url = resolvedAudio.audioUrl;
        console.log(
          "[UnifiedPlayer] Podcast audio source:",
          resolvedAudio.source,
        );
      }

      setBundle((prev) => {
        if (sourceType !== "podcast") {
          return data;
        }

        const sameEpisode =
          prev &&
          String(prev.id || "") === String(data.id || "") &&
          String(prev.source_type || "") === String(data.source_type || "");

        if (!sameEpisode) {
          return data;
        }

        const preservedPosition = mergePodcastResumePosition(
          prev?.metadata?.current_position,
          data.metadata?.current_position,
        );
        const preservedFinished = Boolean(
          prev?.metadata?.is_finished || data.metadata?.is_finished,
        );

        return {
          ...data,
          metadata: {
            ...(data.metadata || {}),
            current_position: preservedPosition,
            is_finished: preservedFinished,
          },
        };
      });
    } catch (e: unknown) {
      if (e instanceof Error) {
        setError(e.message);
      } else {
        setError("Unknown error");
      }
    } finally {
      setLoading(false);
    }
  }

  loadContentRef.current = loadContent;

  const handleAddAllToReviewQueue = useCallback(async () => {
    cancelFocusReplayFlow();
    const success = await addAllToReviewQueue();
    if (!success) return;
    setShowStudySidebarMobile(false);
    wasPlayingBeforeBasketRef.current = false;
    setLastJumpPosition(null);
  }, [addAllToReviewQueue, cancelFocusReplayFlow]);

  // Convert ContentBlocks to AudioSegments
  const segments = useMemo(() => {
    if (!bundle?.blocks) return [];
    return bundle.blocks
      .filter((block: ContentBlock) => block.type === "audio_segment")
      .map((block: ContentBlock, idx: number) => ({
        index: idx,
        text: block.text || "",
        sentences: block.sentences || [block.text || ""],
        startTime: block.start_time || 0,
        endTime: block.end_time || 0,
      })) as AudioSegment[];
  }, [bundle?.blocks]);

  const subtitleSyncedSegments = useMemo(() => {
    if (subtitleOffsetSeconds === 0) return segments;
    return segments.map((segment) => {
      const nextStart = Math.max(0, segment.startTime + subtitleOffsetSeconds);
      const rawEnd = segment.endTime + subtitleOffsetSeconds;
      const nextEnd = rawEnd > nextStart ? rawEnd : nextStart + 0.05;
      return {
        ...segment,
        startTime: nextStart,
        endTime: nextEnd,
      };
    });
  }, [segments, subtitleOffsetSeconds]);

  const activeWordbookSet = useMemo(
    () => toCustomWordbookSet(settings.activeWordbookWords),
    [settings.activeWordbookWords],
  );

  const activeWordbookHighlights = useMemo(() => {
    if (activeWordbookSet.size === 0 || segments.length === 0) {
      return new Set<string>();
    }

    const sourceText = segments
      .map((segment) =>
        segment.sentences.length > 0
          ? segment.sentences.join(" ")
          : segment.text,
      )
      .join(" ");
    return extractCustomWordbookHighlights(sourceText, activeWordbookSet);
  }, [activeWordbookSet, segments]);

  // Audio Player Hook
  const { state: audioState, actions: audioActions } = useAudioPlayer({
    audioUrl: resolveBackendResourceUrl(bundle?.audio_url || "", {
      accessTokenFallback: "never",
    }),
    segments: subtitleSyncedSegments,
    initialPlaybackRate: settings.podcastSpeed || 1,
  });

  useEffect(() => {
    const imageUrl =
      sourceType === "podcast"
        ? typeof bundle?.metadata?.image_url === "string"
          ? bundle.metadata.image_url.trim()
          : ""
        : "";

    if (!audioState.isPlaying || !imageUrl) {
      return;
    }

    return applyTemporaryPageIcons(imageUrl);
  }, [
    sourceType,
    bundle?.id,
    bundle?.metadata?.image_url,
    audioState.isPlaying,
  ]);

  useEffect(() => {
    if (sourceType !== "audiobook" || !contentId) {
      return;
    }
    if (!audioState.isPlaying) return;

    const timer = window.setInterval(() => {
      const position = Math.max(0, audioState.currentTime || 0);
      void saveAudiobookProgress(String(contentId), {
        track_index: audiobookTrackIndex,
        position_seconds: position,
        duration_seconds: Math.max(0, Number(audioState.duration || 0)),
        is_finished: false,
        last_mode: "timeline",
      }).catch((error: unknown) => {
        console.warn("[UnifiedPlayer] Audiobook progress sync failed:", error);
      });
    }, 5000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    sourceType,
    contentId,
    audiobookTrackIndex,
    audioState.isPlaying,
    audioState.currentTime,
    audioState.duration,
  ]);

  useEffect(() => {
    if (sourceType !== "audiobook" || !contentId) {
      return;
    }
    if (audioState.isPlaying) return;

    const position = Math.max(0, audioState.currentTime || 0);
    if (position <= 0) return;

    void saveAudiobookProgress(String(contentId), {
      track_index: audiobookTrackIndex,
      position_seconds: position,
      duration_seconds: Math.max(0, Number(audioState.duration || 0)),
      is_finished: false,
      last_mode: "timeline",
    }).catch((error: unknown) => {
      console.warn("[UnifiedPlayer] Audiobook pause sync failed:", error);
    });
  }, [
    sourceType,
    contentId,
    audiobookTrackIndex,
    audioState.isPlaying,
    audioState.currentTime,
    audioState.duration,
  ]);

  // Handle word click
  const handleWordClick = useCallback(
    (word: string, sentence: string) => {
      markPodcastInteraction();
      const cleanWord = word.toLowerCase().trim();
      if (!cleanWord) return;

      const activeSegment =
        segments[Math.max(0, audioState.activeSegmentIndex)] || null;
      const sentenceIndex = activeSegment?.index ?? 0;
      const sourceId = buildSourceId(sentenceIndex);
      trackLookup({
        word: cleanWord,
        sentence,
        sentenceIndex,
        sourceId,
      });

      hookHandleWordClick(cleanWord, sentence, undefined, {
        sourceType: sourceType === "podcast" ? "podcast" : "audiobook",
        sourceId,
      });
    },
    [
      hookHandleWordClick,
      sourceType,
      segments,
      audioState.activeSegmentIndex,
      buildSourceId,
      markPodcastInteraction,
      trackLookup,
    ],
  );

  const handlePlayInspectorAudio = useCallback(
    (text: string) => {
      markPodcastInteraction();
      if (!text) return;
      playAuthenticatedTts(text, inspectorAudioRef.current)
        .then((handle) => {
          inspectorAudioRef.current = handle;
        })
        .catch((error) => {
          console.error("[UnifiedPlayer] Failed to play pronunciation:", error);
        });
    },
    [markPodcastInteraction],
  );

  useEffect(() => {
    return () => {
      stopAndReleaseTts(inspectorAudioRef.current);
      inspectorAudioRef.current = null;
    };
  }, []);

  const handleMarkWordAsKnown = useCallback(
    async (word: string) => {
      markPodcastInteraction();
      const normalizedWord = word.trim().toLowerCase();
      if (!normalizedWord) return;

      try {
        await apiPut("/api/proficiency/word", {
          word: normalizedWord,
          status: "mastered",
        });
        setSessionKnownWords((prev) => {
          const next = new Set(prev);
          next.add(normalizedWord);
          return next;
        });
        setGlobalStudyWordSet((prev) => {
          if (!prev.has(normalizedWord)) return prev;
          const next = new Set(prev);
          next.delete(normalizedWord);
          return next;
        });
        setGlobalStudyPhraseSet((prev) => {
          if (!prev.has(normalizedWord)) return prev;
          const next = new Set(prev);
          next.delete(normalizedWord);
          return next;
        });
        addToast(`Marked "${word}" as known`, "success");
        closeInspector();
      } catch (error) {
        console.error("[UnifiedPlayer] Failed to mark word as known:", error);
        addToast("Failed to sync status to server", "error");
      }
    },
    [addToast, closeInspector, markPodcastInteraction],
  );

  const seekPrevSentence = useCallback(() => {
    markPodcastInteraction();
    cancelFocusReplayFlow();
    if (!segments.length) return;

    const baseIndex =
      sentenceNavIndexRef.current != null
        ? sentenceNavIndexRef.current
        : audioState.activeSegmentIndex >= 0
          ? audioState.activeSegmentIndex
          : 0;
    const target = Math.max(0, baseIndex - 1);
    sentenceNavIndexRef.current = target;
    lastSentenceNavAtRef.current = Date.now();

    const shouldResume = audioState.isPlaying;
    audioActions.seekToSegment(target);
    if (shouldResume) {
      void audioActions.play();
    }
  }, [
    audioActions,
    audioState.activeSegmentIndex,
    audioState.isPlaying,
    cancelFocusReplayFlow,
    markPodcastInteraction,
    segments,
  ]);

  const seekNextSentence = useCallback(() => {
    markPodcastInteraction();
    cancelFocusReplayFlow();
    if (!segments.length) return;

    const baseIndex =
      sentenceNavIndexRef.current != null
        ? sentenceNavIndexRef.current
        : audioState.activeSegmentIndex >= 0
          ? audioState.activeSegmentIndex
          : 0;
    const target = Math.min(segments.length - 1, baseIndex + 1);
    sentenceNavIndexRef.current = target;
    lastSentenceNavAtRef.current = Date.now();

    const shouldResume = audioState.isPlaying;
    audioActions.seekToSegment(target);
    if (shouldResume) {
      void audioActions.play();
    }
  }, [
    audioActions,
    audioState.activeSegmentIndex,
    audioState.isPlaying,
    cancelFocusReplayFlow,
    markPodcastInteraction,
    segments,
  ]);

  const clearQuickJumpStyles = useCallback(() => {
    for (const element of quickJumpStyledElementsRef.current) {
      element.style.outline = "";
      element.style.outlineOffset = "";
      element.style.backgroundColor = "";
      element.style.borderRadius = "";
    }
    quickJumpStyledElementsRef.current = [];
  }, []);

  const collectQuickJumpTargets = useCallback((): QuickJumpTarget[] => {
    const root = playerShellRef.current;
    if (!root) return [];

    let activeSegment = root.querySelector<HTMLElement>(
      '[data-audio-segment-active="true"]',
    );
    if (!activeSegment) {
      const currentIdx = Math.max(0, audioState.activeSegmentIndex);
      activeSegment = root.querySelector<HTMLElement>(
        `[data-audio-segment-index="${currentIdx}"]`,
      );
    }
    if (!activeSegment) {
      activeSegment = root.querySelector<HTMLElement>(
        "[data-audio-segment-index]",
      );
    }
    if (!activeSegment) return [];

    const clickable = Array.from(
      activeSegment.querySelectorAll<HTMLElement>(
        "span[data-word][data-sentence]",
      ),
    ).filter((el) => Boolean(el.dataset.word?.trim()));

    const labels = buildQuickJumpLabels(clickable.length);
    return clickable.map((element, idx) => ({
      id: `jump-${idx}`,
      label: labels[idx] || "",
      word: (element.dataset.word || "").trim().toLowerCase(),
      sentence: (element.dataset.sentence || "").trim(),
      isCollocation: element.dataset.collocation === "true",
      element,
    }));
  }, [audioState.activeSegmentIndex]);

  const syncQuickJumpBadges = useCallback(
    (targets: QuickJumpTarget[], selectedIndex: number) => {
      const badges: QuickJumpBadge[] = [];
      const placed: Array<{ x: number; y: number; w: number; h: number }> = [];

      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        const rect = target.element.getBoundingClientRect();
        const estimatedWidth = Math.max(20, 10 + target.label.length * 8);
        const estimatedHeight = 16;

        let x = rect.left;
        let y = rect.top - 22;

        let guard = 0;
        while (
          placed.some((p) =>
            areBadgeRectsOverlapping(p, {
              x,
              y,
              w: estimatedWidth,
              h: estimatedHeight,
            }),
          ) &&
          guard < 12
        ) {
          // Prefer moving upward first; if too high, move slightly right.
          if (y > 8) {
            y -= 14;
          } else {
            x += 14;
          }
          guard += 1;
        }

        placed.push({ x, y, w: estimatedWidth, h: estimatedHeight });

        badges.push({
          id: target.id,
          label: target.label,
          x,
          y,
          isSelected: i === selectedIndex,
          isCollocation: target.isCollocation,
        });
      }
      setQuickJumpBadges(badges);
    },
    [],
  );

  const enterQuickJump = useCallback(() => {
    markPodcastInteraction();
    cancelFocusReplayFlow();
    const targets = collectQuickJumpTargets();
    if (!targets.length) {
      addToast(
        "No clickable words/collocations in current subtitle.",
        "warning",
      );
      return;
    }

    quickJumpResumePlaybackRef.current = audioState.isPlaying;
    if (audioState.isPlaying) {
      audioActions.pause();
    }

    setQuickJumpActive(true);
    setQuickJumpTargets(targets);
    setQuickJumpIndex(0);
    setQuickJumpInput("");
    quickJumpInputRef.current = "";
    syncQuickJumpBadges(targets, 0);
    addToast(
      `Quick Jump active (${targets.length} targets). Type label, then Shift+K to query.`,
      "info",
    );
  }, [
    addToast,
    collectQuickJumpTargets,
    syncQuickJumpBadges,
    audioState.isPlaying,
    audioActions,
    cancelFocusReplayFlow,
    markPodcastInteraction,
  ]);

  const exitQuickJump = useCallback(
    (resumePlayback = true) => {
      setQuickJumpActive(false);
      setQuickJumpTargets([]);
      setQuickJumpIndex(0);
      setQuickJumpInput("");
      quickJumpInputRef.current = "";
      setQuickJumpBadges([]);
      if (
        resumePlayback &&
        quickJumpResumePlaybackRef.current &&
        !selectedWord
      ) {
        quickJumpResumePlaybackRef.current = false;
        void audioActions.play();
        return;
      }
      quickJumpResumePlaybackRef.current = false;
    },
    [audioActions, selectedWord],
  );

  const runQuickJumpLookup = useCallback(
    (index: number) => {
      markPodcastInteraction();
      const target = quickJumpTargets[index];
      if (!target) return;
      setQuickJumpIndex(index);
      exitQuickJump(false);
      target.element.scrollIntoView({ block: "center", behavior: "smooth" });
      handleWordClick(target.word, target.sentence);
    },
    [exitQuickJump, handleWordClick, markPodcastInteraction, quickJumpTargets],
  );

  const jumpToSentence = useCallback(
    (sentenceIndex: number) => {
      markPodcastInteraction();
      cancelFocusReplayFlow();
      setLastJumpPosition({
        time: audioState.currentTime || 0,
        segmentIndex: Math.max(0, audioState.activeSegmentIndex),
      });
      audioActions.seekToSegment(Math.max(0, sentenceIndex));
      setShowStudySidebarMobile(false);
      wasPlayingBeforeBasketRef.current = false;
    },
    [
      audioActions,
      audioState.currentTime,
      audioState.activeSegmentIndex,
      cancelFocusReplayFlow,
      markPodcastInteraction,
    ],
  );

  const returnToLastJumpPosition = useCallback(() => {
    markPodcastInteraction();
    cancelFocusReplayFlow();
    if (!lastJumpPosition) return;
    if (lastJumpPosition.time > 0) {
      audioActions.seekTo(lastJumpPosition.time);
    } else {
      audioActions.seekToSegment(Math.max(0, lastJumpPosition.segmentIndex));
    }
    setLastJumpPosition(null);
    setShowStudySidebarMobile(false);
    wasPlayingBeforeBasketRef.current = false;
  }, [
    audioActions,
    cancelFocusReplayFlow,
    lastJumpPosition,
    markPodcastInteraction,
  ]);

  const handlePlaybackRateChange = useCallback(
    (rate: number) => {
      markPodcastInteraction();
      audioActions.setPlaybackRate(rate);
      if (sourceType === "podcast") {
        updateSetting("podcastSpeed", rate);
      }
    },
    [audioActions, sourceType, updateSetting, markPodcastInteraction],
  );

  const toggleRevealUnclearSentence = useCallback((key: string) => {
    setRevealedUnclearKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const playUnclearMark = useCallback(
    (mark: {
      startTime: number;
      sentenceIndex: number;
      playbackRate?: number;
    }) => {
      markPodcastInteraction();
      cancelFocusReplayFlow();
      if (typeof mark.playbackRate === "number") {
        audioActions.setPlaybackRate(mark.playbackRate);
      }
      audioActions.seekTo(mark.startTime);
      sentenceNavIndexRef.current = mark.sentenceIndex;
      lastSentenceNavAtRef.current = Date.now();
      if (!audioState.isPlaying) {
        void audioActions.play();
      }
      setShowStudySidebarMobile(false);
      wasPlayingBeforeBasketRef.current = false;
    },
    [
      audioActions,
      audioState.isPlaying,
      cancelFocusReplayFlow,
      markPodcastInteraction,
    ],
  );

  const closeStudySidebarMobile = useCallback(
    (resumePlayback = true) => {
      setShowStudySidebarMobile(false);
      if (resumePlayback && wasPlayingBeforeBasketRef.current) {
        wasPlayingBeforeBasketRef.current = false;
        void audioActions.play();
        return;
      }
      wasPlayingBeforeBasketRef.current = false;
    },
    [audioActions],
  );

  const handleMarkUnclearAtCurrentSentence = useCallback(() => {
    if (sourceType !== "podcast") return;
    if (!focusListening || !focusQuickMarkEnabled) return;

    cancelFocusReplayFlow();

    const currentTime = Number(audioState.currentTime || 0);
    const {
      targetSegment: segment,
      anchorTime: markAnchorTime,
      replayWindow,
    } = resolveUnclearMarkReplaySelection(
      subtitleSyncedSegments,
      currentTime,
      DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
    );

    if (!segment || !replayWindow) {
      addToast("No active subtitle sentence to mark.", "warning");
      return;
    }

    const sentence = getSentenceText(segment).trim() || segment.text || "";
    trackUnclearMark({
      sentence,
      sentenceIndex: segment.index,
      sourceId: buildSourceId(segment.index),
      markedAtTime: markAnchorTime,
      startTime: replayWindow.startTime,
      endTime: replayWindow.endTime,
      autoReplayCountUsed: unclearAutoReplayCount,
    });

    if (unclearAutoReplayCount <= 0) {
      cancelFocusReplayFlow();
      setFocusReplayNotice("Marked unclear sentence");
      return;
    }

    const nextTask = createReplayTask({
      sentenceIndex: segment.index,
      startTime: replayWindow.startTime,
      endTime: replayWindow.endTime,
      loops: unclearAutoReplayCount,
    });
    if (!nextTask) {
      cancelFocusReplayFlow();
      return;
    }

    audioActions.pause();
    clearPendingFocusReplayStart();
    const replayToken = focusReplayStartTokenRef.current + 1;
    focusReplayStartTokenRef.current = replayToken;

    void playFocusReplayCue().then(() => {
      if (focusReplayStartTokenRef.current !== replayToken) return;

      audioActions.seekTo(nextTask.startTime);

      const leadInMs = getFocusReplayLeadInMs(
        0,
        DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS,
      );
      focusReplayStartTimerRef.current = window.setTimeout(() => {
        focusReplayStartTimerRef.current = null;
        if (focusReplayStartTokenRef.current !== replayToken) return;
        setFocusReplayTask(nextTask);
        focusReplayGuardUntilMsRef.current = Date.now() + 150;
        void audioActions.play();
      }, leadInMs);
    });

    setFocusReplayNotice(
      `Marked at -${DEFAULT_UNCLEAR_MARK_REWIND_SECONDS}s, cue + replay x${unclearAutoReplayCount}`,
    );
  }, [
    sourceType,
    focusListening,
    focusQuickMarkEnabled,
    subtitleSyncedSegments,
    audioState.currentTime,
    addToast,
    getSentenceText,
    trackUnclearMark,
    buildSourceId,
    unclearAutoReplayCount,
    audioActions,
    cancelFocusReplayFlow,
    clearPendingFocusReplayStart,
    playFocusReplayCue,
  ]);

  useEffect(() => {
    if (!focusReplayNotice) return;
    const timer = window.setTimeout(() => {
      setFocusReplayNotice(null);
    }, 1400);
    return () => {
      window.clearTimeout(timer);
    };
  }, [focusReplayNotice]);

  useEffect(() => {
    if (sourceType !== "podcast") {
      if (focusReplayTask || focusReplayStartTimerRef.current != null) {
        cancelFocusReplayFlow();
      }
      return;
    }
    if (!focusReplayTask) return;

    const current = Number(audioState.currentTime || 0);
    if (isOutsideReplayWindow(focusReplayTask, current)) {
      cancelFocusReplayFlow();
      return;
    }

    const result = tickReplayTask({
      task: focusReplayTask,
      currentTime: current,
      nowMs: Date.now(),
      guardUntilMs: focusReplayGuardUntilMsRef.current,
    });
    focusReplayGuardUntilMsRef.current = result.guardUntilMs;

    if (result.seekTo != null) {
      void playFocusReplayCue();
      audioActions.seekTo(result.seekTo);
      void audioActions.play();
      setFocusReplayTask(result.task);
      return;
    }

    if (result.task !== focusReplayTask) {
      setFocusReplayTask(result.task);
    }
  }, [
    sourceType,
    focusReplayTask,
    audioState.currentTime,
    audioActions,
    audioState.isPlaying,
    cancelFocusReplayFlow,
    playFocusReplayCue,
  ]);

  useEffect(() => {
    if (!focusReplayTask) {
      focusReplayPrevPlayingRef.current = audioState.isPlaying;
      return;
    }
    const justPaused =
      focusReplayPrevPlayingRef.current && !audioState.isPlaying;
    focusReplayPrevPlayingRef.current = audioState.isPlaying;
    if (justPaused) {
      cancelFocusReplayFlow();
    }
  }, [focusReplayTask, audioState.isPlaying, cancelFocusReplayFlow]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.id) return;
    if (initialSeekAppliedRef.current === bundle.id) return;
    if (!audioState.duration || audioState.duration <= 0) return;

    const isFinished = Boolean(bundle.metadata?.is_finished);
    const currentPosition = Number(bundle.metadata?.current_position || 0);

    if (
      !isFinished &&
      currentPosition > 1 &&
      currentPosition < audioState.duration - 1
    ) {
      audioActions.seekTo(currentPosition);
      podcastCurrentTimeRef.current = currentPosition;
      podcastLastPositionRef.current = currentPosition;
    }

    initialSeekAppliedRef.current = bundle.id;
  }, [audioActions, audioState.duration, bundle, sourceType]);

  useEffect(() => {
    if (sourceType !== "audiobook" || !bundle?.id) return;
    if (initialSeekAppliedRef.current === bundle.id) return;
    if (!audioState.duration || audioState.duration <= 0) return;

    const currentPosition = Number(bundle.metadata?.current_position || 0);
    if (currentPosition > 1 && currentPosition < audioState.duration - 1) {
      audioActions.seekTo(currentPosition);
    }

    initialSeekAppliedRef.current = bundle.id;
  }, [audioActions, audioState.duration, bundle, sourceType]);

  useEffect(() => {
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    if (sourceType !== "podcast" || !episodeId || !audioState.isPlaying) {
      return;
    }

    const timer = window.setInterval(() => {
      const position = podcastCurrentTimeRef.current || 0;
      if (position <= 0) return;

      void savePositionLocal(
        episodeId,
        position,
        audioState.playbackRate,
        false,
      )
        .then((localPos) => {
          if (!localPos) return;
          void podcastApi.syncPosition(episodeId, {
            position: localPos.position,
            timestamp: localPos.timestamp,
            deviceId: localPos.deviceId,
            deviceType: localPos.deviceType,
            playbackRate: localPos.playbackRate,
            isFinished: false,
            duration: Math.round(audioState.duration || 0),
          });
        })
        .catch((error: unknown) => {
          console.warn("[UnifiedPlayer] Position sync failed:", error);
        });
    }, 5000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    audioState.isPlaying,
    audioState.playbackRate,
    audioState.duration,
  ]);

  useEffect(() => {
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    if (sourceType !== "podcast" || !episodeId) {
      prevIsPlayingRef.current = audioState.isPlaying;
      return;
    }

    const justPaused = prevIsPlayingRef.current && !audioState.isPlaying;
    prevIsPlayingRef.current = audioState.isPlaying;
    if (!justPaused) return;

    const tracker = podcastSessionTrackerRef.current;
    if (tracker) {
      void tracker.ingest("pause").catch((error: unknown) => {
        console.warn("[UnifiedPlayer] Failed to flush session:", error);
      });
    }

    const pauseAt = Date.now();
    accumulatePodcastActiveSeconds(pauseAt);
    podcastActiveIdleUntilMsRef.current = pauseAt;

    const position = podcastCurrentTimeRef.current || 0;
    if (position <= 0) return;

    void savePositionLocal(episodeId, position, audioState.playbackRate, false)
      .then(async (localPos) => {
        if (!localPos) return;
        const payload = {
          position: localPos.position,
          timestamp: localPos.timestamp,
          deviceId: localPos.deviceId,
          deviceType: localPos.deviceType,
          playbackRate: localPos.playbackRate,
          isFinished: false,
          duration: Math.round(audioState.duration || 0),
        };
        await podcastApi.syncPosition(episodeId, payload);
      })
      .catch((error: unknown) => {
        console.warn("[UnifiedPlayer] Pause sync failed:", error);
      });
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    audioState.isPlaying,
    audioState.playbackRate,
    audioState.duration,
    accumulatePodcastActiveSeconds,
  ]);

  const finalizePodcastSession = useCallback(
    async (isFinished: boolean) => {
      if (sourceType !== "podcast") return;

      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;

      podcastSessionIdRef.current = null;
      setPodcastSessionId(null);
      podcastSessionTrackerRef.current = null;
      podcastLastPositionRef.current = 0;

      try {
        await tracker.end(isFinished);
      } catch (error) {
        console.warn("[UnifiedPlayer] Failed to end podcast session:", error);
      } finally {
        tracker.dispose();
      }
    },
    [sourceType],
  );

  useEffect(() => {
    if (sourceType !== "podcast") return;
    if (audioState.isPlaying) {
      markPodcastInteraction();
    }
  }, [
    sourceType,
    audioState.isPlaying,
    audioState.currentTime,
    markPodcastInteraction,
  ]);

  useEffect(() => {
    podcastCurrentTimeRef.current = audioState.currentTime || 0;
    podcastIsPlayingRef.current = audioState.isPlaying;
    podcastPlaybackRateRef.current = audioState.playbackRate;
  }, [audioState.currentTime, audioState.isPlaying, audioState.playbackRate]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.metadata?.episode_id) {
      return;
    }

    if (!audioState.isPlaying) return;

    if (podcastFinalizedRef.current) return;

    const canStartTracking =
      audioState.isPlaying || (podcastCurrentTimeRef.current || 0) > 0;

    if (!canStartTracking) return;

    if (!podcastSessionIdRef.current) {
      const tracker = new PodcastSessionTracker({
        episodeId: bundle.metadata.episode_id as number,
        listeningMode: "intensive",
        getSnapshot: () => ({
          positionSeconds: podcastCurrentTimeRef.current || 0,
          playbackRate: podcastPlaybackRateRef.current || 1,
          isPlaying: podcastIsPlayingRef.current,
        }),
      });

      podcastSessionTrackerRef.current = tracker;

      void tracker
        .start()
        .then((res) => {
          podcastSessionIdRef.current = res.session_id;
          setPodcastSessionId(res.session_id);
          podcastLastPositionRef.current = podcastCurrentTimeRef.current || 0;
          podcastActiveLastTickMsRef.current = Date.now();

          if (audioState.isPlaying) {
            void tracker.ingest("manual").catch((error: unknown) => {
              console.warn(
                "[UnifiedPlayer] Failed to anchor resumed playback:",
                error,
              );
            });
          }
        })
        .catch((error: unknown) => {
          podcastSessionTrackerRef.current = null;
          console.warn(
            "[UnifiedPlayer] Failed to start podcast session:",
            error,
          );
        });
    }
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    audioState.isPlaying,
    audioState.playbackRate,
  ]);

  useEffect(() => {
    const episodeId = Number(bundle?.metadata?.episode_id || 0);
    if (sourceType !== "podcast" || !episodeId) {
      podcastSessionWasPlayingRef.current = audioState.isPlaying;
      return;
    }

    const justResumed =
      !podcastSessionWasPlayingRef.current && audioState.isPlaying;
    podcastSessionWasPlayingRef.current = audioState.isPlaying;
    if (!justResumed) return;

    const tracker = podcastSessionTrackerRef.current;
    if (!tracker) return;

    void tracker.ingest("manual").catch((error: unknown) => {
      console.warn("[UnifiedPlayer] Failed to anchor resumed playback:", error);
    });
  }, [sourceType, bundle?.metadata?.episode_id, audioState.isPlaying]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.metadata?.episode_id) {
      return;
    }

    if (!podcastSessionId) {
      return;
    }

    const timer = window.setInterval(() => {
      if (!podcastIsPlayingRef.current) return;
      podcastLastPositionRef.current = podcastCurrentTimeRef.current || 0;

      const tracker = podcastSessionTrackerRef.current;
      if (!tracker) return;
      void tracker.ingest("heartbeat").catch((error: unknown) => {
        console.warn("[UnifiedPlayer] Failed to update session:", error);
      });
    }, 5000);

    return () => {
      window.clearInterval(timer);
    };
  }, [sourceType, bundle?.metadata?.episode_id, podcastSessionId]);

  useEffect(() => {
    if (sourceType !== "podcast" || !bundle?.metadata?.episode_id) {
      return;
    }

    const duration =
      audioState.duration || Number(bundle.metadata?.duration_seconds || 0);
    const reachedEnd =
      duration > 0 &&
      audioState.currentTime >= duration - 0.5 &&
      !audioState.isPlaying;

    if (reachedEnd && !podcastFinalizedRef.current) {
      podcastFinalizedRef.current = true;
      void finalizePodcastSession(true);
    }
  }, [
    sourceType,
    bundle?.metadata?.episode_id,
    bundle?.metadata?.duration_seconds,
    audioState.currentTime,
    audioState.duration,
    audioState.isPlaying,
    finalizePodcastSession,
  ]);

  useEffect(() => {
    podcastSessionTrackerRef.current?.dispose();
    podcastSessionTrackerRef.current = null;
    podcastSessionIdRef.current = null;
    setPodcastSessionId(null);
    podcastActiveSecondsRef.current = 0;
    podcastActiveLastTickMsRef.current = 0;
    podcastActiveIdleUntilMsRef.current = 0;
    podcastLastPositionRef.current = 0;
    podcastIsPlayingRef.current = false;
    podcastPlaybackRateRef.current = 1;
    podcastFinalizedRef.current = false;
    podcastSessionWasPlayingRef.current = false;
    initialSeekAppliedRef.current = null;
    sentenceNavIndexRef.current = null;
  }, [sourceType, bundle?.id]);

  useEffect(() => {
    if (audioState.activeSegmentIndex < 0) return;
    if (quickJumpActive) return;

    const now = Date.now();
    if (now - lastSentenceNavAtRef.current < 320) return;

    sentenceNavIndexRef.current = audioState.activeSegmentIndex;
  }, [audioState.activeSegmentIndex, quickJumpActive]);

  useEffect(() => {
    if (sourceType !== "podcast") return;

    const handleBeforeUnload = () => {
      podcastSessionTrackerRef.current?.sendBeacon("pagehide", false);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return;
      podcastSessionTrackerRef.current?.sendBeacon("hidden", false);
    };

    const handlePageHide = () => {
      podcastSessionTrackerRef.current?.sendBeacon("pagehide", false);
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [sourceType]);

  useEffect(() => {
    return () => {
      if (sourceType !== "podcast") return;
      if (podcastFinalizedRef.current) return;
      void finalizePodcastSession(false);
    };
  }, [sourceType, bundle?.id, finalizePodcastSession]);

  useEffect(() => {
    lastCollocationBucketRef.current = null;
  }, [bundle?.id]);

  // Continuously load collocations around current playback position.
  // This ensures later subtitles are recognized, not only the first screen.
  useEffect(() => {
    if (!segments.length) return;

    const activeIndex = Math.max(0, audioState.activeSegmentIndex);
    const bucketSize = 8;
    const currentBucket = Math.floor(activeIndex / bucketSize);

    // Avoid reloading on every single subtitle tick.
    if (lastCollocationBucketRef.current === currentBucket) return;
    lastCollocationBucketRef.current = currentBucket;

    const start = Math.max(0, currentBucket * bucketSize - 8);
    const end = Math.min(
      segments.length,
      (currentBucket + 1) * bucketSize + 40,
    );

    const sentences = segments
      .slice(start, end)
      .flatMap((segment) =>
        segment.sentences.length > 0 ? segment.sentences : [segment.text],
      )
      .filter((sentence) => Boolean(sentence && sentence.trim()));

    const uniqueSentences = Array.from(new Set(sentences));

    if (uniqueSentences.length > 0) {
      void loadCollocations(uniqueSentences);
    }
  }, [segments, audioState.activeSegmentIndex, loadCollocations]);

  // Handle auto-pause/resume on word lookup
  useEffect(() => {
    const prevSelectedWord = prevSelectedWordRef.current;

    if (selectedWord && !prevSelectedWord) {
      // Opening Inspector
      if (audioState.isPlaying) {
        wasPlayingRef.current = true;
        audioActions.pause();
      } else {
        wasPlayingRef.current = false;
      }
    } else if (!selectedWord && prevSelectedWord) {
      // Closing Inspector
      if (wasPlayingRef.current) {
        audioActions.play();
        wasPlayingRef.current = false;
      }
    }

    prevSelectedWordRef.current = selectedWord;
  }, [selectedWord, audioState.isPlaying, audioActions]);

  // Convert bundle to renderer props format
  const rendererProps = useMemo(() => {
    if (!bundle) return null;
    return {
      bundle,
      highlightSet: activeWordbookHighlights,
      studyWordSet: globalStudyWordSet,
      studyPhraseSet: globalStudyPhraseSet,
      knownWords: sessionKnownWords,
      showHighlights: true,
      getCollocations: (sentence: string): Collocation[] =>
        filterCollocationsByLevel(
          (getCollocations(sentence) ?? []).map((item) => ({
            reasoning: item.reasoning,
            text: item.text,
            key_word: item.key_word ?? "",
            start_word_idx: item.start_word_idx,
            end_word_idx: item.end_word_idx,
            difficulty: item.difficulty,
            confidence: item.confidence,
          })),
          settings.collocationDisplayLevel || "core",
        ),
      onWordClick: handleWordClick,
      hideTranscript: sourceType === "podcast" && focusListening,
      focusReplayCount: unclearAutoReplayCount,
      focusMarkLeadSeconds: DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
      focusUnclearCount: sortedUnclearMarks.length,
      // Pass player state/actions/segments
      segments: subtitleSyncedSegments,
      bookmarkedSentenceKeys: new Set(bookmarkedSentences.map((s) => s.key)),
      getSentenceKey,
      onToggleSentenceBookmark: handleToggleSentenceBookmark,
      state: audioState,
      actions: {
        ...audioActions,
        setPlaybackRate: handlePlaybackRateChange,
      },
      onFocusMark:
        sourceType === "podcast" && focusListening && focusQuickMarkEnabled
          ? () => {
              markPodcastInteraction();
              handleMarkUnclearAtCurrentSentence();
            }
          : undefined,
    };
  }, [
    bundle,
    activeWordbookHighlights,
    globalStudyWordSet,
    globalStudyPhraseSet,
    sessionKnownWords,
    getCollocations,
    settings.collocationDisplayLevel,
    handleWordClick,
    sourceType,
    focusListening,
    unclearAutoReplayCount,
    sortedUnclearMarks.length,
    subtitleSyncedSegments,
    bookmarkedSentences,
    getSentenceKey,
    handleToggleSentenceBookmark,
    audioState,
    audioActions,
    handlePlaybackRateChange,
    focusQuickMarkEnabled,
    markPodcastInteraction,
    handleMarkUnclearAtCurrentSentence,
  ]);

  useEffect(() => {
    clearQuickJumpStyles();
    if (!quickJumpActive || !quickJumpTargets.length) {
      setQuickJumpBadges([]);
      return;
    }

    quickJumpStyledElementsRef.current = quickJumpTargets.map(
      (item) => item.element,
    );
    for (let i = 0; i < quickJumpTargets.length; i++) {
      const target = quickJumpTargets[i];
      const selected = i === quickJumpIndex;
      target.element.style.outline = selected
        ? "2px solid rgb(var(--color-semantic-warning-rgb) / 0.95)"
        : "2px dashed rgb(var(--color-semantic-warning-rgb) / 0.85)";
      target.element.style.outlineOffset = "2px";
      target.element.style.borderRadius = "0.25rem";
      target.element.style.backgroundColor = target.isCollocation
        ? "rgb(var(--color-semantic-warning-rgb) / 0.16)"
        : "rgb(var(--color-semantic-warning-rgb) / 0.1)";
    }

    syncQuickJumpBadges(quickJumpTargets, quickJumpIndex);
    return () => {
      clearQuickJumpStyles();
    };
  }, [
    clearQuickJumpStyles,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    syncQuickJumpBadges,
  ]);

  useLayoutEffect(() => {
    if (!quickJumpActive || !quickJumpTargets.length) return;

    const sync = () => syncQuickJumpBadges(quickJumpTargets, quickJumpIndex);
    sync();

    const timer = window.setInterval(sync, 180);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
    };
  }, [quickJumpActive, quickJumpTargets, quickJumpIndex, syncQuickJumpBadges]);

  useEffect(() => {
    if (sourceType !== "podcast") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      markPodcastInteraction();

      if (event.key === "?" || (event.shiftKey && event.key === "/")) {
        event.preventDefault();
        setShowHotkeyHelp((prev) => !prev);
        return;
      }

      if (event.key === "[") {
        event.preventDefault();
        adjustSubtitleOffset(-SUBTITLE_OFFSET_STEP_SECONDS);
        return;
      }

      if (event.key === "]") {
        event.preventDefault();
        adjustSubtitleOffset(SUBTITLE_OFFSET_STEP_SECONDS);
        return;
      }

      if (event.key === "\\") {
        event.preventDefault();
        resetSubtitleOffset();
        return;
      }

      if (event.key === "Escape" && showHotkeyHelp) {
        event.preventDefault();
        setShowHotkeyHelp(false);
        return;
      }

      if (event.key === "Escape" && selectedWord) {
        event.preventDefault();
        closeInspector();
        return;
      }

      if (quickJumpActive) {
        if (event.key === "Escape") {
          event.preventDefault();
          exitQuickJump();
          return;
        }

        if (event.key === ";") {
          event.preventDefault();
          if (!quickJumpTargets.length) return;
          const next = (quickJumpIndex + 1) % quickJumpTargets.length;
          setQuickJumpIndex(next);
          setQuickJumpInput("");
          quickJumpInputRef.current = "";
          return;
        }

        if (event.key === ",") {
          event.preventDefault();
          if (!quickJumpTargets.length) return;
          const next =
            (quickJumpIndex - 1 + quickJumpTargets.length) %
            quickJumpTargets.length;
          setQuickJumpIndex(next);
          setQuickJumpInput("");
          quickJumpInputRef.current = "";
          return;
        }

        if (event.key === "K" || event.key === "Enter") {
          event.preventDefault();
          runQuickJumpLookup(quickJumpIndex);
          return;
        }

        if (event.key === "Backspace") {
          event.preventDefault();
          const next = quickJumpInputRef.current.slice(0, -1);
          quickJumpInputRef.current = next;
          setQuickJumpInput(next);
          return;
        }

        if (/^[a-zA-Z]$/.test(event.key)) {
          event.preventDefault();
          const typed = event.key.toLowerCase();
          const appended = (quickJumpInputRef.current + typed).slice(0, 2);
          const fallback = typed;
          const nextInput = quickJumpTargets.some((t) =>
            t.label.startsWith(appended),
          )
            ? appended
            : fallback;

          setQuickJumpInput(nextInput);
          quickJumpInputRef.current = nextInput;

          const exact = quickJumpTargets.findIndex(
            (t) => t.label === nextInput,
          );
          if (exact >= 0) {
            setQuickJumpIndex(exact);
            quickJumpTargets[exact].element.scrollIntoView({
              block: "center",
              behavior: "smooth",
            });
            return;
          }
          const prefixed = quickJumpTargets.findIndex((t) =>
            t.label.startsWith(nextInput),
          );
          if (prefixed >= 0) {
            setQuickJumpIndex(prefixed);
          }
        }

        return;
      }

      if (
        (event.key === "m" || event.key === "M") &&
        focusListening &&
        focusQuickMarkEnabled
      ) {
        if (event.repeat) return;
        event.preventDefault();
        handleMarkUnclearAtCurrentSentence();
        return;
      }

      if (event.key === " ") {
        event.preventDefault();
        cancelFocusReplayFlow();
        audioActions.togglePlay();
        return;
      }

      if (event.key === "j" || event.key === "ArrowDown") {
        if (event.repeat) return;
        event.preventDefault();
        seekNextSentence();
        return;
      }

      if (event.key === "k" || event.key === "ArrowUp") {
        if (event.repeat) return;
        event.preventDefault();
        seekPrevSentence();
        return;
      }

      if (event.key === "s" || (event.key === "Enter" && event.ctrlKey)) {
        event.preventDefault();
        enterQuickJump();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [
    sourceType,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    quickJumpInput,
    exitQuickJump,
    runQuickJumpLookup,
    adjustSubtitleOffset,
    resetSubtitleOffset,
    audioActions,
    seekNextSentence,
    seekPrevSentence,
    enterQuickJump,
    markPodcastInteraction,
    selectedWord,
    closeInspector,
    showHotkeyHelp,
    focusListening,
    focusQuickMarkEnabled,
    handleMarkUnclearAtCurrentSentence,
    cancelFocusReplayFlow,
  ]);

  if (loading) {
    return (
      <div className="flex h-safe-viewport-titlebar items-center justify-center bg-bg-base">
        <div className="text-center space-y-4">
          <Loader2 className="w-8 h-8 animate-spin text-accent-primary mx-auto" />
          <p className="text-text-muted text-sm">Loading content...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-safe-viewport-titlebar items-center justify-center bg-bg-base">
        <div className="text-center space-y-4 max-w-md px-6">
          <AlertCircle className="w-12 h-12 text-semantic-danger mx-auto" />
          <p className="text-semantic-danger font-mono">{error}</p>
          <button
            onClick={() => navigate(-1)}
            className="text-accent-primary hover:underline font-mono text-sm uppercase tracking-wider"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  const feedTitle =
    typeof bundle?.metadata?.feed_title === "string"
      ? bundle.metadata.feed_title
      : null;
  const toolbarControlCardClass =
    "flex min-w-0 flex-col gap-1 rounded-md border border-border bg-bg-base/70 px-2.5 py-2";
  const toolbarLabelClass =
    "text-[10px] font-mono uppercase tracking-[0.18em] text-text-muted whitespace-nowrap";
  const toolbarSegmentClass =
    "inline-flex h-8 items-center rounded-md border border-border bg-bg-surface p-0.5";
  const toolbarSegmentButtonClass =
    "h-7 px-2.5 rounded text-[10px] leading-none whitespace-nowrap transition-colors";
  const toolbarModeSegmentButtonClass =
    "h-7 min-w-0 flex-1 px-2.5 rounded text-[10px] leading-none whitespace-nowrap transition-colors";
  const toolbarSubtitleButtonClass =
    "h-7 px-2 rounded text-[10px] leading-none whitespace-nowrap text-text-secondary hover:text-text-primary hover:bg-bg-elevated transition-colors";
  const mobileToolbarModeButtonClass =
    "h-7 min-w-0 flex-1 px-1.5 rounded text-[10px] leading-none whitespace-nowrap font-mono uppercase tracking-wide transition-colors";
  const mobileToolbarIconButtonClass =
    "h-7 w-6 rounded text-[10px] leading-none text-text-secondary hover:text-text-primary hover:bg-bg-elevated transition-colors";

  return (
    <div className="relative h-safe-viewport-titlebar flex flex-col overflow-hidden overscroll-none bg-bg-base">
      {/* Header */}
      <header className="relative z-20 shrink-0 border-b border-border-default bg-bg-base/90 pt-px backdrop-blur-xl">
        <div className="max-w-4xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3">
          <div className="flex items-center gap-2.5 sm:gap-4">
            <button
              onClick={() => navigate(-1)}
              className="w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center bg-bg-surface border border-border text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-all group"
            >
              <ArrowLeft className="w-4 h-4 sm:w-5 sm:h-5 group-hover:-translate-x-0.5 transition-transform" />
            </button>

            <div className="flex-1 min-w-0">
              <h1 className="text-base sm:text-lg font-medium text-text-primary truncate">
                {bundle?.title || "Audio Player"}
              </h1>
              {feedTitle && (
                <p className="text-[11px] sm:text-xs text-text-muted truncate">
                  {feedTitle}
                </p>
              )}
            </div>

            <div className="hidden sm:block text-xs font-mono text-text-muted uppercase tracking-wider px-2 py-1 bg-bg-surface rounded border border-border">
              {sourceType === "podcast"
                ? focusListening
                  ? "Focused Listening"
                  : "Intensive Listening"
                : "Audiobook"}
            </div>

            <button
              onClick={() => {
                cancelFocusReplayFlow();
                setShowStudySidebarMobile((prev) => {
                  if (!prev && audioState.isPlaying) {
                    // Opening: record playing state and pause
                    wasPlayingBeforeBasketRef.current = true;
                    audioActions.pause();
                  } else if (prev && wasPlayingBeforeBasketRef.current) {
                    // Closing via toggle: resume if was playing before
                    wasPlayingBeforeBasketRef.current = false;
                    void audioActions.play();
                  }
                  return !prev;
                });
              }}
              className="md:hidden h-9 px-2 rounded-lg border border-border bg-bg-surface text-text-secondary hover:text-text-primary hover:bg-bg-elevated transition-colors"
              title="Open lookup and sentence list"
            >
              <ListChecks className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <section className="relative z-10 shrink-0 border-b border-border-default/70 bg-bg-base/70 backdrop-blur-sm">
        <div className="max-w-4xl mx-auto px-3 sm:px-4 py-2 sm:py-3 space-y-2">
          <div className="rounded-lg border border-border bg-bg-surface/80 px-2 py-2 space-y-2">
            <div
              className={`sm:hidden grid items-center gap-1.5 ${
                sourceType === "podcast"
                  ? "grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto]"
                  : "grid-cols-[minmax(0,1fr)_auto]"
              }`}
            >
              {sourceType === "podcast" && (
                <div
                  className={`inline-flex h-8 min-w-0 items-center rounded-md border p-0.5 ${
                    focusListening
                      ? "border-accent-primary/35 bg-accent-primary/[0.08]"
                      : "border-border bg-bg-base/70"
                  }`}
                >
                  <button
                    onClick={() => {
                      cancelFocusReplayFlow();
                      setFocusListening(true);
                    }}
                    className={`${mobileToolbarModeButtonClass} ${
                      focusListening
                        ? "bg-accent-primary/15 text-accent-primary"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                    title="Focus Listening"
                  >
                    Focus
                  </button>
                  <button
                    onClick={() => {
                      cancelFocusReplayFlow();
                      setFocusListening(false);
                    }}
                    className={`${mobileToolbarModeButtonClass} ${
                      !focusListening
                        ? "bg-bg-elevated text-text-primary"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                    title="Intensive Listening"
                  >
                    Intensive
                  </button>
                </div>
              )}

              <div className="inline-flex h-8 min-w-0 items-center rounded-md border border-border bg-bg-base/65 p-0.5">
                <button
                  onClick={() =>
                    adjustSubtitleOffset(-SUBTITLE_OFFSET_STEP_SECONDS)
                  }
                  className={mobileToolbarIconButtonClass}
                  title="Shift subtitles earlier ([)"
                >
                  -
                </button>
                <span
                  className="inline-flex h-7 min-w-[3.2rem] items-center justify-center px-1 text-[10px] font-mono text-text-secondary"
                  title="Subtitle timing offset"
                >
                  {formatSubtitleOffset(subtitleOffsetSeconds)}
                </span>
                <button
                  onClick={() =>
                    adjustSubtitleOffset(SUBTITLE_OFFSET_STEP_SECONDS)
                  }
                  className={mobileToolbarIconButtonClass}
                  title="Shift subtitles later (])"
                >
                  +
                </button>
                <button
                  onClick={resetSubtitleOffset}
                  className={`${mobileToolbarIconButtonClass} border-l border-border`}
                  title="Reset subtitle offset (\\)"
                >
                  0
                </button>
              </div>

              <button
                onClick={() => setShowSessionSettings((prev) => !prev)}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition-colors ${
                  showSessionSettings
                    ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
                    : "border-border bg-bg-base/70 text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                }`}
                title="Session controls"
                aria-expanded={showSessionSettings}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span className="sr-only">Session controls</span>
              </button>
            </div>

            <div className="hidden sm:flex items-stretch gap-2 min-w-0 flex-wrap">
              {sourceType === "podcast" && (
                <div className={`${toolbarControlCardClass} sm:w-[320px]`}>
                  <span className={toolbarLabelClass}>Learning Mode</span>
                  <div className={`${toolbarSegmentClass} w-full`}>
                    <button
                      onClick={() => {
                        cancelFocusReplayFlow();
                        setFocusListening(true);
                      }}
                      className={`${toolbarModeSegmentButtonClass} ${
                        focusListening
                          ? "bg-accent-primary/15 text-accent-primary"
                          : "text-text-secondary hover:text-text-primary"
                      }`}
                      title="Hide transcript and mark unclear moments"
                    >
                      Focus Listening
                    </button>
                    <button
                      onClick={() => {
                        cancelFocusReplayFlow();
                        setFocusListening(false);
                      }}
                      className={`${toolbarModeSegmentButtonClass} ${
                        !focusListening
                          ? "bg-bg-elevated text-text-primary"
                          : "text-text-secondary hover:text-text-primary"
                      }`}
                      title="Keep transcript visible"
                    >
                      Intensive
                    </button>
                  </div>
                </div>
              )}

              <div
                className={`${toolbarControlCardClass} sm:min-w-[176px] sm:ml-auto`}
              >
                <span className={toolbarLabelClass}>Subtitle</span>
                <div className={toolbarSegmentClass}>
                  <button
                    onClick={() =>
                      adjustSubtitleOffset(-SUBTITLE_OFFSET_STEP_SECONDS)
                    }
                    className={toolbarSubtitleButtonClass}
                    title="Shift subtitles earlier ([)"
                  >
                    -
                  </button>
                  <span
                    className="inline-flex h-7 items-center px-2 text-[10px] font-mono text-text-secondary"
                    title="Subtitle timing offset"
                  >
                    {formatSubtitleOffset(subtitleOffsetSeconds)}
                  </span>
                  <button
                    onClick={() =>
                      adjustSubtitleOffset(SUBTITLE_OFFSET_STEP_SECONDS)
                    }
                    className={toolbarSubtitleButtonClass}
                    title="Shift subtitles later (])"
                  >
                    +
                  </button>
                  <button
                    onClick={resetSubtitleOffset}
                    className={`${toolbarSubtitleButtonClass} border-l border-border`}
                    title="Reset subtitle offset (\\)"
                  >
                    0
                  </button>
                </div>
              </div>

              <div className={toolbarControlCardClass}>
                <span className={toolbarLabelClass}>Session</span>
                <button
                  onClick={() => setShowSessionSettings((prev) => !prev)}
                  className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md border px-2.5 text-[10px] font-mono uppercase tracking-wider transition-colors ${
                    showSessionSettings
                      ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
                      : "border-border bg-bg-surface text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                  }`}
                  title="Show additional listening controls"
                  aria-expanded={showSessionSettings}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {showSessionSettings ? "Hide Controls" : "Session"}
                </button>
              </div>
            </div>

            {showSessionSettings && (
              <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
                {sourceType === "podcast" && (
                  <div className="inline-flex items-center gap-2">
                    <button
                      onClick={() => setShowHotkeyHelp((prev) => !prev)}
                      className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[10px] font-mono uppercase tracking-wider transition-colors ${
                        showHotkeyHelp
                          ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
                          : "border-border bg-bg-base/80 text-text-secondary hover:text-text-primary hover:border-border-hover"
                      }`}
                      title="Keyboard help (?)"
                    >
                      <Keyboard className="h-3.5 w-3.5" />
                      Hotkeys
                    </button>
                    <span className={toolbarLabelClass}>Keymap</span>
                    <div className={toolbarSegmentClass}>
                      <button
                        onClick={() =>
                          updateSetting("podcastKeymapMode", "standard")
                        }
                        className={`${toolbarSegmentButtonClass} ${
                          (settings.podcastKeymapMode || "vim") === "standard"
                            ? "bg-bg-elevated text-text-primary"
                            : "text-text-secondary hover:text-text-primary"
                        }`}
                        title="Use standard shortcuts"
                      >
                        Standard
                      </button>
                      <button
                        onClick={() =>
                          updateSetting("podcastKeymapMode", "vim")
                        }
                        className={`${toolbarSegmentButtonClass} ${
                          (settings.podcastKeymapMode || "vim") === "vim"
                            ? "bg-bg-elevated text-text-primary"
                            : "text-text-secondary hover:text-text-primary"
                        }`}
                        title="Use Vim shortcuts"
                      >
                        Vim
                      </button>
                    </div>
                  </div>
                )}

                <div className="inline-flex items-center gap-2">
                  <span className={toolbarLabelClass}>Collocations</span>
                  <CollocationDifficultySwitch compact toolbar />
                </div>
              </div>
            )}
          </div>

          {sourceType === "podcast" && focusReplayNotice && (
            <div className="text-[11px] text-accent-primary font-mono uppercase tracking-wider">
              {focusReplayNotice}
            </div>
          )}
        </div>
      </section>

      {/* Content with optional sidebar */}
      <div ref={playerShellRef} className="flex-1 flex min-h-0 relative">
        {/* Main content */}
        <main className="flex-1 flex flex-col min-h-0">
          {rendererProps && <AudioPlayerUI {...rendererProps} />}
        </main>

        {!showStudySidebarDesktop && (
          <button
            onClick={() => setShowStudySidebarDesktop(true)}
            className="hidden lg:flex fixed right-0 top-1/2 -translate-y-1/2 z-50 flex-col items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm hover:text-text-primary hover:bg-bg-elevated transition-colors"
            title="Expand study basket"
          >
            <ListChecks className="w-4 h-4" />
            <ArrowLeft className="w-4 h-4" />
          </button>
        )}

        {showStudySidebarDesktop && (
          <>
            <button
              onClick={() => setShowStudySidebarDesktop(false)}
              className="hidden lg:block fixed left-0 right-0 bottom-0 top-[var(--lumoralingo-titlebar-height,0px)] z-40 bg-text-primary/20"
              aria-label="Close study basket"
            />
            <aside className="hidden lg:flex fixed right-0 top-[calc(var(--lumoralingo-titlebar-height,0px)+0.75rem)] bottom-4 z-50 w-80 max-w-[92vw] rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 backdrop-blur-xl flex-col overflow-hidden shadow-2xl">
              <div className="p-3 border-b border-border space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
                    Study Basket
                  </div>
                  <button
                    onClick={() => setShowStudySidebarDesktop(false)}
                    className="inline-flex items-center justify-center rounded border border-border h-7 w-7 text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors"
                    title="Collapse study basket"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  onClick={handleAddAllToReviewQueue}
                  disabled={isAddingToReview}
                  className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded border border-accent-primary/40 bg-accent-primary/15 text-accent-primary text-[11px] disabled:opacity-60"
                >
                  <Plus className="w-3 h-3" />
                  {isAddingToReview ? "Adding..." : "Add All to Review"}
                </button>
              </div>

              <div className="p-3 overflow-y-auto space-y-4 min-h-0">
                <div className="text-[11px] text-text-muted leading-relaxed">
                  Batch add collected lookups and bookmarked sentences to your
                  review queue.
                </div>
                {lastJumpPosition && (
                  <button
                    onClick={returnToLastJumpPosition}
                    className="w-full px-2 py-1.5 rounded border border-border bg-bg-surface text-xs text-text-secondary hover:bg-bg-elevated"
                  >
                    Back to Previous Position
                  </button>
                )}

                <section>
                  <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
                    Lookups ({lookupItems.length})
                  </div>
                  <div className="space-y-2">
                    {lookupItems.map((item) => (
                      <div
                        key={item.key}
                        onClick={() => jumpToSentence(item.sentenceIndex)}
                        className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm text-text-primary font-medium truncate">
                            {item.text}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              removeLookupItem(item.key);
                            }}
                            className="text-text-muted hover:text-semantic-danger"
                            title="Remove lookup"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="text-[10px] text-text-muted mt-1 line-clamp-2">
                          {item.sentence || "(No context sentence)"}
                        </div>
                      </div>
                    ))}
                    {lookupItems.length === 0 && (
                      <div className="text-xs text-text-muted">
                        Click words/collocations in active subtitle lines.
                      </div>
                    )}
                  </div>
                </section>

                <section>
                  <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
                    Saved Sentences ({bookmarkedSentences.length})
                  </div>
                  <div className="space-y-2">
                    {bookmarkedSentences.map((item) => (
                      <div
                        key={item.key}
                        onClick={() => jumpToSentence(item.sentenceIndex)}
                        className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-sm text-text-secondary leading-snug">
                            {item.sentence}
                          </p>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              removeBookmarkedSentence(item.key);
                            }}
                            className="text-text-muted hover:text-semantic-danger mt-0.5"
                            title="Remove sentence"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {bookmarkedSentences.length === 0 && (
                      <div className="text-xs text-text-muted">
                        Bookmark useful subtitle sentences first.
                      </div>
                    )}
                  </div>
                </section>

                <section>
                  <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
                    Unclear Marks ({sortedUnclearMarks.length})
                  </div>
                  <div className="space-y-2">
                    {sortedUnclearMarks.map((item) => {
                      const showSentence =
                        !focusTranscriptRevealOnDemand ||
                        revealedUnclearKeys.has(item.key);
                      return (
                        <div
                          key={item.key}
                          onClick={() =>
                            playUnclearMark({
                              startTime: item.startTime,
                              sentenceIndex: item.sentenceIndex,
                            })
                          }
                          className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-text-muted font-mono">
                              #{item.sentenceIndex} • x{item.markCount}
                            </span>
                            <button
                              onClick={(event) => {
                                event.stopPropagation();
                                removeUnclearMark(item.key);
                              }}
                              className="text-text-muted hover:text-semantic-danger"
                              title="Mark resolved"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {showSentence ? (
                            <p className="mt-1 text-sm text-text-secondary leading-snug">
                              {item.sentence || "(No transcript text)"}
                            </p>
                          ) : (
                            <p className="mt-1 text-xs text-text-muted">
                              Transcript hidden - click Show Transcript when
                              needed.
                            </p>
                          )}

                          <div className="mt-2 flex items-center gap-1.5">
                            <button
                              onClick={(event) => {
                                event.stopPropagation();
                                playUnclearMark({
                                  startTime: item.startTime,
                                  sentenceIndex: item.sentenceIndex,
                                });
                              }}
                              className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                            >
                              Play
                            </button>
                            <button
                              onClick={(event) => {
                                event.stopPropagation();
                                playUnclearMark({
                                  startTime: item.startTime,
                                  sentenceIndex: item.sentenceIndex,
                                  playbackRate: 0.8,
                                });
                              }}
                              className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                            >
                              0.8x
                            </button>
                            <button
                              onClick={(event) => {
                                event.stopPropagation();
                                playUnclearMark({
                                  startTime: item.startTime,
                                  sentenceIndex: item.sentenceIndex,
                                  playbackRate: 0.6,
                                });
                              }}
                              className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                            >
                              0.6x
                            </button>
                            {focusTranscriptRevealOnDemand && (
                              <button
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleRevealUnclearSentence(item.key);
                                }}
                                className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                              >
                                {showSentence ? "Hide" : "Show"} Transcript
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {sortedUnclearMarks.length === 0 && (
                      <div className="text-xs text-text-muted">
                        In Focus mode, press M (desktop) or tap Mark (mobile) to
                        mark unclear moments (rewinds{" "}
                        {DEFAULT_UNCLEAR_MARK_REWIND_SECONDS}s).
                      </div>
                    )}
                  </div>
                </section>
              </div>
            </aside>
          </>
        )}

        {showStudySidebarMobile && (
          <button
            onClick={() => closeStudySidebarMobile()}
            className="lg:hidden fixed inset-0 z-40 bg-text-primary/20"
            aria-label="Close study basket"
          />
        )}

        <aside
          className={`lg:hidden fixed inset-x-0 bottom-0 z-50 max-h-[80vh] rounded-t-2xl border-x border-t border-border bg-bg-surface/95 shadow-2xl backdrop-blur-xl flex flex-col overflow-hidden transition-transform duration-200 ${
            showStudySidebarMobile
              ? "translate-y-0"
              : "translate-y-[110%] pointer-events-none"
          }`}
        >
          <div className="p-3 border-b border-border flex items-center justify-between">
            <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
              Study Basket
            </div>
            <button
              onClick={() => closeStudySidebarMobile()}
              className="text-text-muted hover:text-text-primary"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          </div>
          <div className="p-3 space-y-3 overflow-y-auto min-h-0 overscroll-y-contain pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]">
            <button
              onClick={handleAddAllToReviewQueue}
              disabled={isAddingToReview}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded border border-accent-primary/40 bg-accent-primary/15 text-accent-primary text-xs disabled:opacity-60"
            >
              <Plus className="w-3.5 h-3.5" />
              {isAddingToReview ? "Adding..." : "Add All to Review"}
            </button>
            <div className="text-xs text-text-muted">
              Lookups: {lookupItems.length} | Sentences:{" "}
              {bookmarkedSentences.length} | Unclear:{" "}
              {sortedUnclearMarks.length}
            </div>
            <div className="text-[11px] text-text-muted leading-relaxed">
              Batch add collected lookups and bookmarked sentences to your
              review queue.
            </div>
            {lastJumpPosition && (
              <button
                onClick={returnToLastJumpPosition}
                className="w-full px-2 py-1.5 rounded border border-border bg-bg-surface text-xs text-text-secondary hover:bg-bg-elevated"
              >
                Back to Previous Position
              </button>
            )}

            <section className="space-y-2 pr-1">
              <div className="text-[11px] text-text-muted uppercase tracking-wider">
                Lookups
              </div>
              {lookupItems.map((item) => (
                <div
                  key={item.key}
                  onClick={() => jumpToSentence(item.sentenceIndex)}
                  className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm text-text-primary font-medium truncate">
                      {item.text}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        removeLookupItem(item.key);
                      }}
                      className="text-text-muted hover:text-semantic-danger"
                      title="Remove lookup"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="text-[10px] text-text-muted mt-1 line-clamp-2">
                    {item.sentence || "(No context sentence)"}
                  </div>
                </div>
              ))}
              {lookupItems.length === 0 && (
                <div className="text-xs text-text-muted">
                  Click words/collocations in active subtitle lines.
                </div>
              )}
            </section>

            <section className="space-y-2 pr-1">
              <div className="text-[11px] text-text-muted uppercase tracking-wider">
                Saved Sentences
              </div>
              {bookmarkedSentences.map((item) => (
                <div
                  key={item.key}
                  onClick={() => jumpToSentence(item.sentenceIndex)}
                  className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm text-text-secondary leading-snug">
                      {item.sentence}
                    </p>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        removeBookmarkedSentence(item.key);
                      }}
                      className="text-text-muted hover:text-semantic-danger mt-0.5"
                      title="Remove sentence"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
              {bookmarkedSentences.length === 0 && (
                <div className="text-xs text-text-muted">
                  Bookmark useful subtitle sentences first.
                </div>
              )}
            </section>

            <section className="space-y-2 pr-1">
              <div className="text-[11px] text-text-muted uppercase tracking-wider">
                Unclear Marks
              </div>
              {sortedUnclearMarks.map((item) => {
                const showSentence =
                  !focusTranscriptRevealOnDemand ||
                  revealedUnclearKeys.has(item.key);
                return (
                  <div
                    key={item.key}
                    onClick={() =>
                      playUnclearMark({
                        startTime: item.startTime,
                        sentenceIndex: item.sentenceIndex,
                      })
                    }
                    className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-text-muted font-mono">
                        #{item.sentenceIndex} • x{item.markCount}
                      </span>
                      <button
                        onClick={(event) => {
                          event.stopPropagation();
                          removeUnclearMark(item.key);
                        }}
                        className="text-text-muted hover:text-semantic-danger"
                        title="Mark resolved"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {showSentence ? (
                      <p className="mt-1 text-sm text-text-secondary leading-snug">
                        {item.sentence || "(No transcript text)"}
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-text-muted">
                        Transcript hidden - tap Show Transcript when needed.
                      </p>
                    )}

                    <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                      <button
                        onClick={(event) => {
                          event.stopPropagation();
                          playUnclearMark({
                            startTime: item.startTime,
                            sentenceIndex: item.sentenceIndex,
                          });
                        }}
                        className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                      >
                        Play
                      </button>
                      <button
                        onClick={(event) => {
                          event.stopPropagation();
                          playUnclearMark({
                            startTime: item.startTime,
                            sentenceIndex: item.sentenceIndex,
                            playbackRate: 0.8,
                          });
                        }}
                        className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                      >
                        0.8x
                      </button>
                      <button
                        onClick={(event) => {
                          event.stopPropagation();
                          playUnclearMark({
                            startTime: item.startTime,
                            sentenceIndex: item.sentenceIndex,
                            playbackRate: 0.6,
                          });
                        }}
                        className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                      >
                        0.6x
                      </button>
                      {focusTranscriptRevealOnDemand && (
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleRevealUnclearSentence(item.key);
                          }}
                          className="px-2 py-1 rounded border border-border text-[11px] text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                        >
                          {showSentence ? "Hide" : "Show"} Transcript
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {sortedUnclearMarks.length === 0 && (
                <div className="text-xs text-text-muted">
                  In Focus mode, press M (desktop) or tap Mark (mobile) to mark
                  unclear moments.
                </div>
              )}
            </section>
          </div>
        </aside>

        {selectedWord && (
          <button
            onClick={closeInspector}
            className="md:hidden absolute inset-0 z-20 bg-text-primary/20"
            aria-label="Close word inspector"
          />
        )}

        {quickJumpActive && quickJumpBadges.length > 0 && !selectedWord && (
          <div className="fixed inset-0 z-40 pointer-events-none">
            {quickJumpBadges.map((badge) => (
              <div
                key={badge.id}
                className={`absolute px-1.5 py-0.5 rounded border text-[10px] font-mono tracking-wide ${
                  badge.isSelected
                    ? "border-category-amber text-category-amber bg-bg-surface"
                    : badge.isCollocation
                      ? "border-category-amber/70 text-category-amber/90 bg-bg-elevated"
                      : "border-border text-text-primary bg-bg-surface"
                }`}
                style={{ left: `${badge.x}px`, top: `${badge.y}px` }}
              >
                {badge.label}
              </div>
            ))}
            <div className="absolute right-3 bottom-3 rounded-md border border-border bg-bg-surface px-3 py-1 text-[11px] text-text-secondary font-mono shadow-soft">
              Quick Jump {quickJumpInput ? `(${quickJumpInput})` : ""} | ; next
              , prev | K query | Esc close
            </div>
          </div>
        )}

        {/* Word Inspector Sidebar */}
        {selectedWord && (
          <div className="w-full md:w-96 border-t md:border-t-0 md:border-l border-border overflow-y-auto bg-bg-surface shrink-0 absolute inset-x-0 bottom-0 top-20 md:inset-y-0 md:right-0 md:left-auto z-30 shadow-card rounded-t-2xl md:rounded-none">
            <WordInspector
              selectedWord={selectedWord}
              isPhrase={isPhrase}
              isInspecting={isInspecting}
              inspectorData={inspectorData}
              onPlayAudio={handlePlayInspectorAudio}
              onMarkAsKnown={handleMarkWordAsKnown}
              currentSentenceContext={currentSentenceContext}
              contextExplanation={contextExplanation}
              isExplaining={isExplaining}
              currentStyle={explainStyle}
              onExplainStyle={changeExplainStyle}
              onClose={closeInspector}
              generatedImage={generatedImage}
              isGeneratingImage={isGeneratingImage}
              onGenerateImage={generateImage}
            />
          </div>
        )}

        {showHotkeyHelp && (
          <div
            className="fixed inset-0 z-50 bg-text-primary/20 backdrop-blur-[1px] flex items-center justify-center p-4"
            onClick={() => setShowHotkeyHelp(false)}
          >
            <div
              className="w-full max-w-md rounded-xl border border-border bg-bg-surface shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                <div className="text-sm font-semibold text-text-primary">
                  Keyboard Help
                </div>
                <button
                  onClick={() => setShowHotkeyHelp(false)}
                  className="text-xs px-2 py-0.5 rounded border border-border text-text-secondary hover:text-text-primary"
                >
                  Esc
                </button>
              </div>
              <div className="p-4 space-y-3 text-xs text-text-secondary">
                <div className="text-text-muted">
                  Mode:{" "}
                  {(settings.podcastKeymapMode || "vim") === "vim"
                    ? "Vim"
                    : "Standard"}
                </div>
                <div className="grid grid-cols-[90px_1fr] gap-y-2 gap-x-3">
                  <div className="text-text-muted">Play/Pause</div>
                  <div className="font-mono">Space</div>
                  <div className="text-text-muted">Prev/Next sentence</div>
                  <div className="font-mono">
                    {(settings.podcastKeymapMode || "vim") === "vim"
                      ? "k / j"
                      : "ArrowUp / ArrowDown"}
                  </div>
                  <div className="text-text-muted">Quick Jump</div>
                  <div className="font-mono">
                    {(settings.podcastKeymapMode || "vim") === "vim"
                      ? "s"
                      : "Ctrl+Enter"}
                  </div>
                  <div className="text-text-muted">Lookup selected</div>
                  <div className="font-mono">Shift+K</div>
                  <div className="text-text-muted">Jump cycle</div>
                  <div className="font-mono">; / ,</div>
                  <div className="text-text-muted">Mark unclear (Focus)</div>
                  <div className="font-mono">M</div>
                  <div className="text-text-muted">Close panel</div>
                  <div className="font-mono">Esc</div>
                  <div className="text-text-muted">Subtitle offset</div>
                  <div className="font-mono">[ / ] / \</div>
                  <div className="text-text-muted">Help</div>
                  <div className="font-mono">?</div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
