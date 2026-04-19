/**
 * Unified Audio Player View
 *
 * Renders time-aligned audio content for both Podcast (with transcription)
 * and Audiobook sources using the shared AudioContentRenderer.
 */

import {
  startTransition,
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
} from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Loader2, AlertCircle } from "lucide-react";
import { apiPost, apiPut } from "../../api/auth";
import { getContentPlayerBundle } from "../../api/contentPlayer";
import {
  getAudiobookProgress,
  saveAudiobookProgress,
} from "../../api/audiobook";
import { getLatestPosition } from "../../utils/localProgress";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import { useGlobalState } from "../../context/GlobalContext";
import {
  useAudioPlayer,
  useCollocationLoader,
  useWordExplainer,
} from "@lumoralingo/shared";
import { filterCollocationsByLevel } from "../../components/content/shared/collocationDifficulty";
import {
  getCollocationVisibilitySegmentRanges,
  snapSegmentRangeToVisibilityBuckets,
  type SegmentRange,
} from "../../components/content/shared/collocationWindow";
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
import { buildPodcastReviewEnqueuePayload } from "./podcastReviewPayload";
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
import {
  HotkeyHelpModal,
  QuickJumpOverlay,
  StudyBasketPanel,
} from "./PlayerPanels";
import PlayerToolbar from "./PlayerToolbar";
import { useStudyHighlightSets } from "./useStudyHighlightSets";
import { usePlayerHotkeys } from "./usePlayerHotkeys";
import { useQuickJump } from "./useQuickJump";
import { usePodcastSessionLifecycle } from "./usePodcastSessionLifecycle";
import { applyLookupToStudyHighlights } from "./studyHighlightSync";
import { buildUnclearMarkPlaybackRequest } from "./studyBasketPlayback";
import { resolveAdjacentSentenceContext } from "./playerSentenceContext";

interface AudioSegment {
  index: number;
  text: string;
  sentences: string[];
  startTime: number;
  endTime: number;
}

export const WORD_INSPECTOR_SHELL_CLASSNAME =
  "w-full md:w-96 border-t md:border-t-0 md:border-l border-border overflow-y-auto bg-bg-surface shrink-0 absolute inset-x-0 bottom-0 top-20 md:inset-y-0 md:right-0 md:left-auto z-[70] shadow-card rounded-t-2xl md:rounded-none";

const STUDY_BASKET_JUMP_COLLLOCATION_DEFER_MS = 600;

export function getDeferredCollocationLoadDelayMs(
  deferUntilMs: number,
  nowMs: number,
): number {
  return Math.max(0, deferUntilMs - nowMs);
}

export default function UnifiedPlayerView() {
  const { sourceType, contentId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [bundle, setBundle] = useState<ContentBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const {
    globalStudyWordSet,
    globalStudyPhraseSet,
    setGlobalStudyWordSet,
    setGlobalStudyPhraseSet,
  } = useStudyHighlightSets(sourceType, contentId);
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
  const lastCollocationRangeKeyRef = useRef<string | null>(null);
  const audiobookInitialSeekAppliedRef = useRef<string | null>(null);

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
    setExtraContext,
    generatedImage,
    isGeneratingImage,
    generateImage,
  } = useWordExplainer();
  const { addToast } = useToast();
  const {
    lookupItems,
    bookmarkedSentences,
    unclearMarks,
    trackLookup,
    trackUnclearMark,
    toggleSentenceBookmark,
    removeLookupItem,
    removeBookmarkedSentence,
    removeUnclearMark,
    incrementUnclearMarkJump,
  } = useStudyBasket({
    sourceType,
    contentId,
  });
  const [showStudySidebarDesktop, setShowStudySidebarDesktop] = useState(false);
  const [showStudySidebarMobile, setShowStudySidebarMobile] = useState(false);
  const wasPlayingBeforeBasketRef = useRef(false);
  const [transcriptVisibleRange, setTranscriptVisibleRange] =
    useState<SegmentRange | null>(null);
  const [lastJumpPosition, setLastJumpPosition] = useState<{
    time: number;
    segmentIndex: number;
  } | null>(null);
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
  const [isEnqueueingPodcastReview, setIsEnqueueingPodcastReview] =
    useState(false);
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
  const deferredCollocationLoadTimerRef = useRef<number | null>(null);
  const deferredCollocationLoadUntilMsRef = useRef(0);
  const sentenceNavIndexRef = useRef<number | null>(null);
  const lastSentenceNavAtRef = useRef(0);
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

  const clearDeferredCollocationLoad = useCallback(() => {
    if (deferredCollocationLoadTimerRef.current != null) {
      window.clearTimeout(deferredCollocationLoadTimerRef.current);
      deferredCollocationLoadTimerRef.current = null;
    }
  }, []);

  const deferCollocationLoadingAfterStudyBasketJump = useCallback(() => {
    deferredCollocationLoadUntilMsRef.current =
      Date.now() + STUDY_BASKET_JUMP_COLLLOCATION_DEFER_MS;
    clearDeferredCollocationLoad();
  }, [clearDeferredCollocationLoad]);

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
      clearDeferredCollocationLoad();
      const ctx = focusReplayCueContextRef.current;
      focusReplayCueContextRef.current = null;
      if (ctx) {
        void ctx.close();
      }
    };
  }, [clearDeferredCollocationLoad, clearPendingFocusReplayStart]);

  useEffect(() => {
    setSessionKnownWords(new Set());
  }, [sourceType, contentId]);

  const getSentenceText = useCallback((segment: AudioSegment) => {
    return segment.sentences[0] || segment.text || "";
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

  const handleEnqueuePodcastReview = useCallback(async () => {
    if (
      sourceType !== "podcast" ||
      !contentId ||
      isEnqueueingPodcastReview ||
      sortedUnclearMarks.length === 0
    ) {
      return;
    }

    setIsEnqueueingPodcastReview(true);
    try {
      await apiPost(
        `/api/content-review/podcast/${encodeURIComponent(contentId)}/enqueue`,
        buildPodcastReviewEnqueuePayload(sortedUnclearMarks),
      );
      addToast("Episode added to Podcast Review Queue", "success");
    } catch (error) {
      console.error("Failed to enqueue podcast content review:", error);
      addToast("Failed to add episode to Podcast Review Queue", "error");
    } finally {
      setIsEnqueueingPodcastReview(false);
    }
  }, [
    addToast,
    contentId,
    isEnqueueingPodcastReview,
    sortedUnclearMarks,
    sourceType,
  ]);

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

  const { markPodcastInteraction } = usePodcastSessionLifecycle({
    sourceType,
    bundle,
    audioState,
    audioActions,
  });
  const audioActionsRef = useRef(audioActions);
  const audioSnapshotRef = useRef({
    currentTime: 0,
    activeSegmentIndex: -1,
    isPlaying: false,
  });
  const markPodcastInteractionRef = useRef(markPodcastInteraction);

  useEffect(() => {
    audioActionsRef.current = audioActions;
    audioSnapshotRef.current = {
      currentTime: audioState.currentTime,
      activeSegmentIndex: audioState.activeSegmentIndex,
      isPlaying: audioState.isPlaying,
    };
    markPodcastInteractionRef.current = markPodcastInteraction;
  }, [
    audioActions,
    audioState.currentTime,
    audioState.activeSegmentIndex,
    audioState.isPlaying,
    markPodcastInteraction,
  ]);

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

  const handleSaveCurrentSentence = useCallback(() => {
    markPodcastInteraction();
    const activeIndex = audioState.activeSegmentIndex;
    if (activeIndex < 0) return;
    const segment = segments[activeIndex];
    if (!segment) return;
    handleToggleSentenceBookmark(segment);
  }, [
    audioState.activeSegmentIndex,
    handleToggleSentenceBookmark,
    markPodcastInteraction,
    segments,
  ]);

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

      const nextHighlights = applyLookupToStudyHighlights(
        cleanWord,
        globalStudyWordSet,
        globalStudyPhraseSet,
      );
      if (nextHighlights.wordSet !== globalStudyWordSet) {
        setGlobalStudyWordSet(nextHighlights.wordSet);
      }
      if (nextHighlights.phraseSet !== globalStudyPhraseSet) {
        setGlobalStudyPhraseSet(nextHighlights.phraseSet);
      }

      const activeSegment =
        segments[Math.max(0, audioState.activeSegmentIndex)] || null;
      const sentenceIndex = activeSegment?.index ?? 0;
      const sourceId = buildSourceId(sentenceIndex);
      const adjacentContext = resolveAdjacentSentenceContext(
        segments,
        sentenceIndex,
        sentence,
      );

      setExtraContext(adjacentContext);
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
      globalStudyWordSet,
      globalStudyPhraseSet,
      buildSourceId,
      markPodcastInteraction,
      setGlobalStudyWordSet,
      setGlobalStudyPhraseSet,
      setExtraContext,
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

  const {
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    setQuickJumpIndex,
    quickJumpInput,
    setQuickJumpInput,
    quickJumpInputRef,
    quickJumpBadges,
    enterQuickJump,
    exitQuickJump,
    runQuickJumpLookup,
  } = useQuickJump({
    playerShellRef,
    activeSegmentIndex: audioState.activeSegmentIndex,
    isPlaying: audioState.isPlaying,
    selectedWord,
    onPause: audioActions.pause,
    onPlay: audioActions.play,
    cancelFocusReplayFlow,
    markPodcastInteraction,
    addToast,
    onLookupWord: handleWordClick,
  });

  const jumpToSentence = useCallback(
    (sentenceIndex: number) => {
      markPodcastInteractionRef.current();
      cancelFocusReplayFlow();
      deferCollocationLoadingAfterStudyBasketJump();
      const snapshot = audioSnapshotRef.current;
      setLastJumpPosition({
        time: snapshot.currentTime || 0,
        segmentIndex: Math.max(0, snapshot.activeSegmentIndex),
      });
      audioActionsRef.current.seekToSegment(Math.max(0, sentenceIndex));
      setShowStudySidebarMobile(false);
      wasPlayingBeforeBasketRef.current = false;
    },
    [cancelFocusReplayFlow, deferCollocationLoadingAfterStudyBasketJump],
  );

  const returnToLastJumpPosition = useCallback(() => {
    markPodcastInteractionRef.current();
    cancelFocusReplayFlow();
    if (!lastJumpPosition) return;
    deferCollocationLoadingAfterStudyBasketJump();
    if (lastJumpPosition.time > 0) {
      audioActionsRef.current.seekTo(lastJumpPosition.time);
    } else {
      audioActionsRef.current.seekToSegment(
        Math.max(0, lastJumpPosition.segmentIndex),
      );
    }
    setLastJumpPosition(null);
    setShowStudySidebarMobile(false);
    wasPlayingBeforeBasketRef.current = false;
  }, [
    cancelFocusReplayFlow,
    deferCollocationLoadingAfterStudyBasketJump,
    lastJumpPosition,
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
      markPodcastInteractionRef.current();
      cancelFocusReplayFlow();
      deferCollocationLoadingAfterStudyBasketJump();
      const playbackRequest = buildUnclearMarkPlaybackRequest(mark);
      const actions = audioActionsRef.current;
      const snapshot = audioSnapshotRef.current;
      actions.setPlaybackRate(playbackRequest.playbackRate);
      actions.seekTo(playbackRequest.startTime);
      sentenceNavIndexRef.current = playbackRequest.sentenceIndex;
      lastSentenceNavAtRef.current = Date.now();
      if (!snapshot.isPlaying) {
        void actions.play();
      }
      setShowStudySidebarMobile(false);
      wasPlayingBeforeBasketRef.current = false;
    },
    [cancelFocusReplayFlow, deferCollocationLoadingAfterStudyBasketJump],
  );

  const closeStudySidebarMobile = useCallback((resumePlayback = true) => {
    setShowStudySidebarMobile(false);
    if (resumePlayback && wasPlayingBeforeBasketRef.current) {
      wasPlayingBeforeBasketRef.current = false;
      void audioActionsRef.current.play();
      return;
    }
    wasPlayingBeforeBasketRef.current = false;
  }, []);

  const openStudySidebarMobile = useCallback(() => {
    cancelFocusReplayFlow();
    setShowStudySidebarMobile((prev) => {
      if (prev) return prev;
      if (audioSnapshotRef.current.isPlaying) {
        wasPlayingBeforeBasketRef.current = true;
        audioActionsRef.current.pause();
      }
      return true;
    });
  }, [cancelFocusReplayFlow]);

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
    if (sourceType !== "audiobook" || !bundle?.id) return;
    if (audiobookInitialSeekAppliedRef.current === bundle.id) return;
    if (!audioState.duration || audioState.duration <= 0) return;

    const currentPosition = Number(bundle.metadata?.current_position || 0);
    if (currentPosition > 1 && currentPosition < audioState.duration - 1) {
      audioActions.seekTo(currentPosition);
    }

    audiobookInitialSeekAppliedRef.current = bundle.id;
  }, [audioActions, audioState.duration, bundle, sourceType]);

  useEffect(() => {
    sentenceNavIndexRef.current = null;
    audiobookInitialSeekAppliedRef.current = null;
  }, [sourceType, bundle?.id]);

  useEffect(() => {
    if (audioState.activeSegmentIndex < 0) return;
    if (quickJumpActive) return;

    const now = Date.now();
    if (now - lastSentenceNavAtRef.current < 320) return;

    sentenceNavIndexRef.current = audioState.activeSegmentIndex;
  }, [audioState.activeSegmentIndex, quickJumpActive]);

  useEffect(() => {
    lastCollocationRangeKeyRef.current = null;
  }, [bundle?.id]);

  const handleVisibleSegmentRangeChange = useCallback(
    (range: SegmentRange | null) => {
      const nextRange =
        range != null
          ? snapSegmentRangeToVisibilityBuckets(range, segments.length)
          : null;

      startTransition(() => {
        setTranscriptVisibleRange((prev) => {
          if (
            prev?.start === nextRange?.start &&
            prev?.end === nextRange?.end
          ) {
            return prev;
          }
          return nextRange;
        });
      });
    },
    [segments.length],
  );

  // Keep collocation work bounded to the active sentence neighborhood plus the
  // currently visible virtualized transcript range, so manual scrolling can
  // eagerly reveal phrase highlights without loading the entire transcript.
  useEffect(() => {
    if (!segments.length) return;

    const activeIndex = Math.max(0, audioState.activeSegmentIndex);
    const ranges = getCollocationVisibilitySegmentRanges({
      activeSegmentIndex: activeIndex,
      segmentsLength: segments.length,
      viewportRange: transcriptVisibleRange,
    });
    const nextRangeKey = ranges
      .map((range) => `${range.start}:${range.end}`)
      .join("|");

    if (lastCollocationRangeKeyRef.current === nextRangeKey) return;
    lastCollocationRangeKeyRef.current = nextRangeKey;

    const sentences = ranges
      .flatMap((range) => segments.slice(range.start, range.end))
      .flatMap((segment) =>
        segment.sentences.length > 0 ? segment.sentences : [segment.text],
      )
      .filter((sentence) => Boolean(sentence && sentence.trim()));

    const uniqueSentences = Array.from(new Set(sentences));

    if (!uniqueSentences.length) return;

    const remainingDelayMs = getDeferredCollocationLoadDelayMs(
      deferredCollocationLoadUntilMsRef.current,
      Date.now(),
    );

    // A study-basket jump already forces transcript/window updates.
    // Delay collocation refresh briefly so the sidebar can stay responsive right after the jump.
    if (remainingDelayMs > 0) {
      clearDeferredCollocationLoad();
      deferredCollocationLoadTimerRef.current = window.setTimeout(() => {
        deferredCollocationLoadTimerRef.current = null;
        void loadCollocations(uniqueSentences);
      }, remainingDelayMs);
      return;
    }

    clearDeferredCollocationLoad();
    void loadCollocations(uniqueSentences);
  }, [
    segments,
    audioState.activeSegmentIndex,
    transcriptVisibleRange,
    clearDeferredCollocationLoad,
    loadCollocations,
  ]);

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
      onVisibleSegmentRangeChange: handleVisibleSegmentRangeChange,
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
    handleVisibleSegmentRangeChange,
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

  usePlayerHotkeys({
    sourceType,
    showHotkeyHelp,
    setShowHotkeyHelp,
    selectedWord,
    closeInspector,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    setQuickJumpIndex,
    quickJumpInputRef,
    setQuickJumpInput,
    runQuickJumpLookup,
    exitQuickJump,
    enterQuickJump,
    focusListening,
    focusQuickMarkEnabled,
    handleMarkUnclearAtCurrentSentence,
    handleSaveCurrentSentence,
    markPodcastInteraction,
    adjustSubtitleOffset,
    subtitleOffsetStepSeconds: SUBTITLE_OFFSET_STEP_SECONDS,
    resetSubtitleOffset,
    cancelFocusReplayFlow,
    audioActions,
    seekNextSentence,
    seekPrevSentence,
  });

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
  const isPodcastCompletionState =
    sourceType === "podcast" &&
    (Boolean(bundle?.metadata?.is_finished) ||
      (audioState.duration > 0 &&
        audioState.currentTime >= Math.max(audioState.duration - 1, 0)));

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
          </div>
        </div>
      </header>

      <PlayerToolbar
        sourceType={sourceType}
        focusListening={focusListening}
        onSetFocusListening={(next) => {
          cancelFocusReplayFlow();
          setFocusListening(next);
        }}
        subtitleOffsetLabel={formatSubtitleOffset(subtitleOffsetSeconds)}
        subtitleOffsetStepSeconds={SUBTITLE_OFFSET_STEP_SECONDS}
        onAdjustSubtitleOffset={adjustSubtitleOffset}
        onResetSubtitleOffset={resetSubtitleOffset}
        showSessionSettings={showSessionSettings}
        onToggleSessionSettings={() => setShowSessionSettings((prev) => !prev)}
        showHotkeyHelp={showHotkeyHelp}
        onToggleHotkeyHelp={() => setShowHotkeyHelp((prev) => !prev)}
        keymapMode={(settings.podcastKeymapMode || "vim") as "vim" | "standard"}
        onSetKeymapMode={(mode) => updateSetting("podcastKeymapMode", mode)}
        focusReplayNotice={focusReplayNotice}
      />

      {sourceType === "podcast" && isPodcastCompletionState && (
        <section className="border-b border-border bg-bg-surface/80 backdrop-blur-sm">
          <div className="mx-auto flex max-w-4xl flex-col gap-3 px-3 py-3 sm:px-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.22em] text-text-muted">
                <CheckCircle2 className="h-3.5 w-3.5 text-accent-primary" />
                Completion State
              </div>
              <p className="mt-2 text-sm leading-6 text-text-secondary">
                Promote this episode into the Podcast Review Queue once your
                unclear marks are ready.
              </p>
              <p className="mt-1 text-xs text-text-muted">
                {sortedUnclearMarks.length > 0
                  ? `${sortedUnclearMarks.length} unclear sentence${sortedUnclearMarks.length > 1 ? "s" : ""} ready for review.`
                  : "Mark unclear sentences first to enable review enrollment."}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleEnqueuePodcastReview()}
              disabled={sortedUnclearMarks.length === 0 || isEnqueueingPodcastReview}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-accent-primary/40 bg-accent-primary/10 px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-accent-primary transition-colors hover:bg-accent-primary/15 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isEnqueueingPodcastReview ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              Add to Podcast Review Queue
            </button>
          </div>
        </section>
      )}

      {/* Content with optional sidebar */}
      <div ref={playerShellRef} className="flex-1 flex min-h-0 relative">
        {/* Main content */}
        <main className="flex-1 flex flex-col min-h-0">
          {rendererProps && <AudioPlayerUI {...rendererProps} />}
        </main>

        <StudyBasketPanel
          showStudySidebarDesktop={showStudySidebarDesktop}
          showStudySidebarMobile={showStudySidebarMobile}
          openStudySidebarMobile={openStudySidebarMobile}
          setShowStudySidebarDesktop={setShowStudySidebarDesktop}
          closeStudySidebarMobile={closeStudySidebarMobile}
          lastJumpPosition={lastJumpPosition}
          returnToLastJumpPosition={returnToLastJumpPosition}
          lookupItems={lookupItems}
          removeLookupItem={removeLookupItem}
          bookmarkedSentences={bookmarkedSentences}
          removeBookmarkedSentence={removeBookmarkedSentence}
          sortedUnclearMarks={sortedUnclearMarks}
          focusTranscriptRevealOnDemand={focusTranscriptRevealOnDemand}
          revealedUnclearKeys={revealedUnclearKeys}
          playUnclearMark={playUnclearMark}
          incrementUnclearMarkJump={incrementUnclearMarkJump}
          removeUnclearMark={removeUnclearMark}
          toggleRevealUnclearSentence={toggleRevealUnclearSentence}
          jumpToSentence={jumpToSentence}
          defaultUnclearMarkRewindSeconds={DEFAULT_UNCLEAR_MARK_REWIND_SECONDS}
        />

        {selectedWord && (
          <button
            onClick={closeInspector}
            className="md:hidden absolute inset-0 z-20 bg-text-primary/20"
            aria-label="Close word inspector"
          />
        )}

        <QuickJumpOverlay
          quickJumpActive={quickJumpActive}
          quickJumpBadges={quickJumpBadges}
          quickJumpInput={quickJumpInput}
          selectedWord={selectedWord}
        />

        {/* Word Inspector Sidebar */}
        {selectedWord && (
          <div className={WORD_INSPECTOR_SHELL_CLASSNAME}>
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

        <HotkeyHelpModal
          showHotkeyHelp={showHotkeyHelp}
          setShowHotkeyHelp={setShowHotkeyHelp}
          keymapMode={
            (settings.podcastKeymapMode || "vim") as "vim" | "standard"
          }
        />
      </div>
    </div>
  );
}
