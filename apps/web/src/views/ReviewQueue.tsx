import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
} from "react";
import type { CSSProperties, MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  RotateCcw,
  CheckCircle,
  Zap,
  Loader2,
  BookOpen,
  RefreshCw,
  SkipForward,
  Volume2,
  Sparkles,
  Brain,
} from "lucide-react";

import ExplanationCard from "../components/sentence-study/views/ExplanationCard";
import { useCollocationLoader, useWordExplainer } from "@lumoralingo/shared";
import WordInspector from "../components/reading/WordInspector";
import { SentenceBlock } from "../components/content/shared";
import { filterCollocationsByLevel } from "../components/content/shared/collocationDifficulty";
import { authFetch, apiGet, apiPost, ApiError } from "../api/auth";
import { useToast } from "../components/ui";
import AppTopNav from "../components/layout/AppTopNav";
import { useGlobalState } from "../context/GlobalContext";
import { usePodcast } from "../context/PodcastContext";
import { navigateBackOr } from "../utils/navigation";
import { trackEvent } from "../utils/analyticsTracker";

interface ReviewQueueItem {
  id: number;
  source_id: string;
  difficulty_type: string;
  sentence_text: string;
  highlighted_items?: string[];
  repetition: number;
  interval_days: number;
}

interface ReviewStats {
  total_items: number;
  due_items: number;
  total_reviews: number;
}

interface ReviewQueueResponse {
  items?: ReviewQueueItem[];
}

interface ReviewContextData {
  previous_sentence?: string;
  target_sentence: string;
  next_sentence?: string;
}

interface ReviewCompleteResult {
  next_review_at: string;
  new_interval: number;
}

interface UndoState {
  mode: "undo" | "redo";
  itemId: number;
  quality: number;
  durationMs: number;
  restoredByInsertion?: boolean;
}

interface HighlightedSentenceProps {
  text: string;
  highlights?: string[];
  clickable?: boolean;
  onWordClick?: (word: string, sentence: string) => void;
  sentence?: string;
}

interface WordExplainerState {
  selectedWord: string | null;
  inspectorData: unknown;
  isInspecting: boolean;
  contextExplanation: string;
  isExplaining: boolean;
  isPhrase: boolean;
  explainStyle: string;
  handleWordClick: (word: string, sentence: string) => void;
  closeInspector: () => void;
  changeExplainStyle: (style: string) => void;
  generatedImage: unknown;
  isGeneratingImage: boolean;
  imagePrompt: string | null;
  generateImage: () => void;
}

// API helpers for SM-2 review system
const api = {
  async getQueue(limit = 20): Promise<ReviewQueueResponse> {
    return apiGet(
      `/api/review/queue?limit=${limit}`,
    ) as Promise<ReviewQueueResponse>;
  },
  async getRandomQueue(limit = 20): Promise<ReviewQueueResponse> {
    return apiGet(
      `/api/review/random?limit=${limit}`,
    ) as Promise<ReviewQueueResponse>;
  },
  async complete(
    itemId: number,
    quality: number,
    durationMs = 0,
  ): Promise<ReviewCompleteResult> {
    return apiPost("/api/review/complete", {
      item_id: itemId,
      quality,
      duration_ms: durationMs,
    }) as Promise<ReviewCompleteResult>;
  },
  async getStats(): Promise<ReviewStats> {
    return apiGet(`/api/review/stats`) as Promise<ReviewStats>;
  },
  async getContext(itemId: number): Promise<ReviewContextData> {
    return apiGet(
      `/api/review/context/${itemId}`,
    ) as Promise<ReviewContextData>;
  },
};

// Rating options per design spec (SM-2 quality scores)
const RATING_OPTIONS = [
  {
    quality: 1,
    label: "Forgot",
    icon: RotateCcw,
    color: "text-semantic-danger",
    bgColor: "bg-semantic-danger/10",
    hoverBg: "hover:bg-semantic-danger/20",
    borderColor: "border-semantic-danger/30",
  },
  {
    quality: 3,
    label: "Remembered",
    icon: CheckCircle,
    color: "text-accent-primary",
    bgColor: "bg-accent-primary/10",
    hoverBg: "hover:bg-accent-primary/20",
    borderColor: "border-accent-primary/30",
  },
  {
    quality: 5,
    label: "Easy",
    icon: Zap,
    color: "text-semantic-warning",
    bgColor: "bg-semantic-warning/10",
    hoverBg: "hover:bg-semantic-warning/20",
    borderColor: "border-semantic-warning/30",
  },
];

// Highlight words in sentence - supports clickable mode for dictionary lookup
const HighlightedSentence = ({
  text,
  highlights = [],
  clickable = false,
  onWordClick,
  sentence,
}: HighlightedSentenceProps) => {
  if (!highlights || highlights.length === 0) {
    return <span>{text}</span>;
  }

  // Build regex pattern from highlights
  const pattern = highlights
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const regex = new RegExp(`(${pattern})`, "gi");
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, i) => {
        const isHighlight = highlights.some(
          (h) => h.toLowerCase() === part.toLowerCase(),
        );
        return isHighlight ? (
          <mark
            key={i}
            className={`bg-accent-primary/20 text-accent-primary px-1 rounded ${
              clickable
                ? "cursor-pointer hover:bg-accent-primary/40 transition-colors animate-[pulse-highlight_1.5s_ease-in-out_2]"
                : ""
            }`}
            style={
              clickable
                ? ({
                    animation: "pulse-highlight 0.6s ease-in-out 3",
                  } as CSSProperties)
                : undefined
            }
            onClick={
              clickable && onWordClick
                ? (e: MouseEvent<HTMLElement>) => {
                    e.stopPropagation();
                    onWordClick(part, sentence || text);
                  }
                : undefined
            }
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
      {/* Inject keyframes for pulse animation */}
      {clickable && (
        <style>{`
                    @keyframes pulse-highlight {
                        0%, 100% { background-color: rgb(var(--color-accent-primary-rgb) / 0.2); }
                        50% { background-color: rgb(var(--color-accent-primary-rgb) / 0.4); box-shadow: 0 0 8px rgb(var(--color-accent-primary-rgb) / 0.3); }
                    }
                `}</style>
      )}
    </>
  );
};

const ReviewQueue = () => {
  const navigate = useNavigate();
  const {
    state: { settings },
  } = useGlobalState() as {
    state: {
      settings: {
        autoPronounce?: boolean;
        collocationDisplayLevel?: "basic" | "core" | "full";
      };
    };
  };
  const { currentEpisode } = usePodcast() as { currentEpisode: unknown | null };
  const [queue, setQueue] = useState<ReviewQueueItem[]>([]);
  const [stats, setStats] = useState<ReviewStats>({
    total_items: 0,
    due_items: 0,
    total_reviews: 0,
  });
  const [loading, setLoading] = useState(true);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [, setLastResult] = useState<ReviewCompleteResult | null>(null);
  const [isRandomMode, setIsRandomMode] = useState(false);
  const [isSentenceOverflowing, setIsSentenceOverflowing] = useState(false);
  const sentenceViewportRef = useRef<HTMLDivElement | null>(null);
  const sentenceContentRef = useRef<HTMLDivElement | null>(null);

  const { getCollocations, loadCollocations } = useCollocationLoader({
    prefetchAhead: 3,
  });

  useEffect(() => {
    const html = document.documentElement;
    const prevHtmlOverflow = html.style.overflow;
    const prevHtmlOverscroll = html.style.overscrollBehavior;
    const prevBodyOverflow = document.body.style.overflow;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;

    html.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
    document.body.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";

    return () => {
      html.style.overflow = prevHtmlOverflow;
      html.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overflow = prevBodyOverflow;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, []);

  // Context state
  const [contextData, setContextData] = useState<ReviewContextData | null>(
    null,
  );
  const [showContext, setShowContext] = useState(false);
  const [loadingContext, setLoadingContext] = useState(false);
  const contextRequestIdRef = useRef(0);
  const activeReviewItemIdRef = useRef<number | null>(null);
  const { addToast } = useToast();

  // Help panel state
  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [helpStage, setHelpStage] = useState(1);
  const [helpContent, setHelpContent] = useState("");
  const [isLoadingHelp, setIsLoadingHelp] = useState(false);
  const helpRequestIdRef = useRef(0);
  const helpContainerRef = useRef<HTMLDivElement | null>(null);

  // Word explainer hook for dictionary lookup in help panel
  const {
    selectedWord: inspectedWord,
    inspectorData,
    isInspecting,
    contextExplanation: wordExplanation,
    isExplaining: isExplainingWord,
    isPhrase,
    explainStyle,
    handleWordClick: baseHandleWordClick,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
  } = useWordExplainer() as WordExplainerState;

  // Audio ref
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Timer state
  const [startTime, setStartTime] = useState(Date.now());

  // Track auto-play history to avoid duplicate playback on re-renders
  // Undo/Redo state
  const [undoState, setUndoState] = useState<UndoState | null>(null);

  // Load queue and stats
  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [queueData, statsData] = await Promise.all([
          api.getQueue(),
          api.getStats(),
        ]);
        setQueue(queueData.items || []);
        setStats(statsData);
      } catch (e) {
        console.error("Failed to load review data:", e);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  // Current item
  const currentItem = queue[currentIndex];

  useEffect(() => {
    activeReviewItemIdRef.current = currentItem?.id ?? null;
    contextRequestIdRef.current += 1;
    setContextData(null);
    setShowContext(false);
    setLoadingContext(false);
  }, [currentItem?.id]);

  const filteredCollocations = filterCollocationsByLevel(
    getCollocations(currentItem?.sentence_text || "") || [],
    settings.collocationDisplayLevel || "core",
  ).map((item) => ({
    reasoning: item.reasoning,
    text: item.text,
    key_word: item.key_word || "",
    start_word_idx: item.start_word_idx,
    end_word_idx: item.end_word_idx,
    difficulty: item.difficulty,
    confidence: item.confidence,
  }));

  useEffect(() => {
    if (!currentItem?.sentence_text) return;
    const contextSentences = [
      currentItem.sentence_text,
      contextData?.previous_sentence,
      contextData?.target_sentence,
      contextData?.next_sentence,
    ].filter((s): s is string => Boolean(s && s.trim()));
    if (contextSentences.length > 0) {
      void loadCollocations(contextSentences);
    }
  }, [currentItem?.sentence_text, contextData, loadCollocations]);

  const resetSentenceViewportScroll = useCallback(() => {
    const viewport = sentenceViewportRef.current;
    if (!viewport) return;
    viewport.scrollTop = 0;
  }, []);

  const measureSentenceOverflow = useCallback(() => {
    const viewport = sentenceViewportRef.current;
    const content = sentenceContentRef.current;
    if (!viewport || !content) {
      setIsSentenceOverflowing(false);
      return;
    }

    const isOverflowing = viewport.scrollHeight > viewport.clientHeight + 2;
    setIsSentenceOverflowing(isOverflowing);

    if (isOverflowing && viewport.scrollTop !== 0) {
      viewport.scrollTop = 0;
    }
  }, []);

  useLayoutEffect(() => {
    resetSentenceViewportScroll();
    measureSentenceOverflow();

    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      measureSentenceOverflow();
      raf2 = window.requestAnimationFrame(() => {
        measureSentenceOverflow();
      });
    });

    const observer = new ResizeObserver(() => {
      measureSentenceOverflow();
    });

    const viewport = sentenceViewportRef.current;
    const content = sentenceContentRef.current;
    if (viewport) observer.observe(viewport);
    if (content) observer.observe(content);

    window.addEventListener("resize", measureSentenceOverflow);

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      observer.disconnect();
      window.removeEventListener("resize", measureSentenceOverflow);
    };
  }, [
    currentItem?.id,
    currentItem?.sentence_text,
    currentItem?.highlighted_items?.length,
    filteredCollocations.length,
    showContext,
    showHelpPanel,
    measureSentenceOverflow,
    resetSentenceViewportScroll,
  ]);

  useEffect(() => {
    if (!currentItem?.id) return;

    let cancelled = false;
    const remeasure = () => {
      if (cancelled) return;
      measureSentenceOverflow();
    };

    const rafId = window.requestAnimationFrame(remeasure);
    const t1 = window.setTimeout(remeasure, 120);
    const t2 = window.setTimeout(remeasure, 360);
    const t3 = window.setTimeout(remeasure, 900);

    const fontSet = document.fonts;
    const onFontsLoaded = () => {
      remeasure();
    };

    if (fontSet) {
      fontSet.addEventListener("loadingdone", onFontsLoaded);
      void fontSet.ready.then(onFontsLoaded).catch(() => {
        // no-op
      });
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      if (fontSet) {
        fontSet.removeEventListener("loadingdone", onFontsLoaded);
      }
    };
  }, [currentItem?.id, measureSentenceOverflow]);

  // Play TTS
  const playAudio = useCallback((text: string) => {
    if (!text) return;
    if (audioRef.current) {
      audioRef.current.pause();
    }
    const url = `/api/tts?text=${encodeURIComponent(text)}`;
    const audio = new Audio(url);
    audioRef.current = audio;
    audio.play().catch((e) => {
      // Ignore autoplay blocks (NotAllowedError)
      if (e.name === "NotAllowedError") {
        console.debug("Autoplay blocked by browser policy");
        return;
      }
      console.error(e);
    });
  }, []);

  // Wrapper for word click to handle auto-pronounce
  const handleWordClick = useCallback(
    (word: string, sentence: string) => {
      if (!word) return;
      if (settings.autoPronounce) {
        playAudio(word);
      }
      baseHandleWordClick(word, sentence);
    },
    [settings.autoPronounce, playAudio, baseHandleWordClick],
  );

  // Reset timer when item changes
  useEffect(() => {
    if (showHelpPanel || isInspecting) return;
    if (currentItem) {
      setStartTime(Date.now());
    }
  }, [
    currentItem,
    settings.autoPronounce,
    playAudio,
    showHelpPanel,
    isInspecting,
  ]);

  // Start random review
  const startRandomReview = async () => {
    setLoading(true);
    try {
      const queueData = await api.getRandomQueue();
      setQueue(queueData.items || []);
      setIsRandomMode(true);
      setCurrentIndex(0);
      setLastResult(null);
      setUndoState(null);
      setContextData(null);
      setShowContext(false);
    } catch (e) {
      console.error("Failed to start random review:", e);
    } finally {
      setLoading(false);
    }
  };

  // Handle rating selection
  const handleRating = useCallback(
    async (quality: number) => {
      if (!currentItem || isSubmitting) return;

      setIsSubmitting(true);
      try {
        if (isRandomMode) {
          await new Promise((r) => setTimeout(r, 300));
          if (currentIndex < queue.length - 1) {
            setCurrentIndex((prev) => prev + 1);
            setLastResult(null);
          } else {
            setQueue([]);
            setLastResult(null);
          }
          return;
        }

        const duration = Date.now() - startTime;
        const result = await api.complete(currentItem.id, quality, duration);
        trackEvent({
          event_name: "review_submit",
          module: "review",
          action: "rate",
          source_type: "review",
          content_id: String(currentItem.id),
          duration_ms: duration,
          attributes: { quality },
        });
        setLastResult(result);

        setUndoState({
          mode: "undo",
          itemId: currentItem.id,
          quality,
          durationMs: duration,
        });

        setShowHelpPanel(false);
        setHelpStage(1);
        setHelpContent("");
        setContextData(null);
        setShowContext(false);

        if (currentIndex < queue.length - 1) {
          setCurrentIndex((prev) => prev + 1);
        } else {
          const queueData = await api.getQueue();
          setQueue(queueData.items || []);
          setCurrentIndex(0);
        }
      } catch (e) {
        console.error("Failed to submit review:", e);
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      currentItem,
      currentIndex,
      queue.length,
      isSubmitting,
      isRandomMode,
      startTime,
    ],
  );

  // Stream explanation content
  const streamExplanation = useCallback(
    async (stage: number) => {
      if (!currentItem) return;

      const currentRequestId = ++helpRequestIdRef.current;
      setIsLoadingHelp(true);
      setHelpContent("");
      setHelpStage(stage);

      const highlightItems = currentItem.highlighted_items ?? [];
      const hasHighlights = highlightItems.length > 0;

      try {
        let res;
        // Stage 1 for highlighted items still focuses on the word/collocation
        if (hasHighlights && stage === 1) {
          const text = highlightItems.join(", ");
          res = await authFetch("/api/sentence-study/explain-word", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text,
              sentence: currentItem.sentence_text,
              style: "brief",
            }),
          });
        } else {
          // All other stages (or items without highlights) use the full sentence simplification/analysis
          res = await authFetch("/api/sentence-study/simplify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sentence: currentItem.sentence_text,
              simplify_type: "meaning",
              stage,
              prev_sentence: contextData?.previous_sentence,
              next_sentence: contextData?.next_sentence,
            }),
          });
        }

        if (helpRequestIdRef.current !== currentRequestId) return;
        if (!res.ok) throw new Error("Failed to fetch explanation");

        if (!res.body) {
          throw new Error("Empty response body");
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let streamedText = "";

        while (true) {
          const { done, value } = await reader.read();
          if (helpRequestIdRef.current !== currentRequestId) {
            reader.cancel();
            return;
          }
          if (done) break;

          const chunk = decoder.decode(value, { stream: true });
          for (const line of chunk.split("\n")) {
            if (helpRequestIdRef.current !== currentRequestId) return;
            if (line.startsWith("data: ")) {
              const data = line.slice(6);
              if (data === "[DONE]" || data.startsWith("[ERROR]")) break;
              try {
                const parsed = JSON.parse(data);
                if (parsed.type === "chunk") {
                  streamedText += parsed.content;
                  setHelpContent(streamedText);
                }
              } catch {
                const decoded = data.replace(/\[NL\]/g, "\n");
                streamedText += decoded;
                setHelpContent(streamedText);
              }
            }
          }
        }
      } catch (e) {
        console.error("Stream explanation error:", e);
        if (helpRequestIdRef.current === currentRequestId) {
          setHelpContent("加载失败，请重试");
        }
      } finally {
        if (helpRequestIdRef.current === currentRequestId) {
          setIsLoadingHelp(false);
        }
      }
    },
    [currentItem, contextData],
  );

  // Auto-scroll help content
  useEffect(() => {
    if (helpContainerRef.current) {
      helpContainerRef.current.scrollTop =
        helpContainerRef.current.scrollHeight;
    }
  }, [helpContent]);

  const handleForgot = useCallback(() => {
    setShowHelpPanel(true);
    streamExplanation(1);
  }, [streamExplanation]);

  const handleHelpResponse = useCallback(
    async (remembered: boolean) => {
      if (remembered) {
        await handleRating(2);
      } else if (helpStage < 4) {
        streamExplanation(helpStage + 1);
      } else {
        await handleRating(1);
      }
    },
    [helpStage, handleRating, streamExplanation],
  );

  const handleRetryHelp = useCallback(() => {
    streamExplanation(helpStage);
  }, [helpStage, streamExplanation]);

  const handleSkipHelp = useCallback(async () => {
    await handleRating(1);
  }, [handleRating]);

  const toggleContext = useCallback(async () => {
    if (!currentItem) return;

    if (showContext) {
      setShowContext(false);
      return;
    }

    if (contextData) {
      setShowContext(true);
      return;
    }

    const requestId = ++contextRequestIdRef.current;
    const requestItemId = currentItem.id;
    setLoadingContext(true);
    try {
      const data = await api.getContext(requestItemId);
      if (
        contextRequestIdRef.current !== requestId ||
        activeReviewItemIdRef.current !== requestItemId
      ) {
        return;
      }
      setContextData(data);
      setShowContext(true);
    } catch (e) {
      console.error("Failed to fetch context:", e);
    } finally {
      if (contextRequestIdRef.current === requestId) {
        setLoadingContext(false);
      }
    }
  }, [currentItem, contextData, showContext]);

  const refreshQueue = useCallback(async () => {
    setLoading(true);
    setIsRandomMode(false);
    try {
      const [queueData, statsData] = await Promise.all([
        api.getQueue(),
        api.getStats(),
      ]);
      setQueue(queueData.items || []);
      setStats(statsData);
      setCurrentIndex(0);
      setLastResult(null);
      setUndoState(null);
      setContextData(null);
      setShowContext(false);
    } catch (e) {
      console.error("Failed to refresh:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleUndoRedo = useCallback(async () => {
    if (loading || isSubmitting || !undoState) return;

    setIsSubmitting(true);
    try {
      if (undoState.mode === "undo") {
        try {
          const restoredItem = (await apiPost(
            "/api/review/undo",
          )) as ReviewQueueItem;
          trackEvent({
            event_name: "review_undo",
            module: "review",
            action: "undo",
            source_type: "review",
          });
          const existingIndex = queue.findIndex(
            (item) => item.id === restoredItem.id,
          );
          if (existingIndex >= 0) {
            setCurrentIndex(existingIndex);
            setUndoState((prev) =>
              prev
                ? { ...prev, mode: "redo", restoredByInsertion: false }
                : prev,
            );
          } else {
            setQueue((prev) => [restoredItem, ...prev]);
            setCurrentIndex(0);
            setUndoState((prev) =>
              prev
                ? { ...prev, mode: "redo", restoredByInsertion: true }
                : prev,
            );
          }
          setLastResult(null);
          setStats((prev) => ({
            ...prev,
            due_items: prev.due_items + 1,
            total_reviews: Math.max(0, prev.total_reviews - 1),
          }));
        } catch (error) {
          if (error instanceof ApiError && error.is(404)) {
            addToast("无可撤销的历史记录", "warning");
            setUndoState(null);
          } else {
            throw error;
          }
        }
      } else if (undoState.mode === "redo") {
        const result = await api.complete(
          undoState.itemId,
          undoState.quality,
          undoState.durationMs,
        );
        setLastResult(result);
        if (undoState.restoredByInsertion) {
          setQueue((prev) => prev.slice(1));
          setCurrentIndex(0);
        } else {
          setCurrentIndex((prev) => Math.min(queue.length - 1, prev + 1));
        }
        setStats((prev) => ({
          ...prev,
          due_items: Math.max(0, prev.due_items - 1),
          total_reviews: prev.total_reviews + 1,
        }));
        setUndoState((prev) =>
          prev ? { ...prev, mode: "undo", restoredByInsertion: false } : prev,
        );
      }
    } catch (e) {
      console.error("Undo/Redo error:", e);
      addToast("操作失败，请重试", "error");
    } finally {
      setIsSubmitting(false);
    }
  }, [loading, isSubmitting, undoState, addToast, queue]);

  // Render empty state
  const renderEmptyState = () => (
    <div className="flex flex-col items-center justify-center flex-1 px-4 relative z-10">
      <div className="w-24 h-24 rounded-full bg-accent-primary/5 flex items-center justify-center mb-8 border border-accent-primary/20 shadow-[0_0_30px_rgba(var(--color-accent-primary-rgb),0.1)] animate-pulse-slow">
        <CheckCircle className="w-12 h-12 text-accent-primary" />
      </div>
      <h2 className="text-3xl font-serif text-text-primary font-bold mb-3 tracking-tight">
        All Caught Up
      </h2>
      <p className="text-text-secondary text-base text-center max-w-sm mb-10 leading-relaxed">
        You've completed your review queue for now. Outstanding effort!
      </p>

      <div className="flex flex-col sm:flex-row gap-4">
        <button
          onClick={startRandomReview}
          className="group relative flex items-center gap-3 px-8 py-4 bg-accent-primary text-text-inverse rounded-xl font-bold uppercase tracking-wider text-sm hover:bg-accent-primary/90 transition-all duration-300 shadow-lg shadow-accent-primary/20 overflow-hidden"
        >
          <div className="absolute inset-0 bg-bg-surface/30 translate-y-full group-hover:translate-y-0 transition-transform duration-300" />
          <Zap className="w-4 h-4 relative z-10" />
          <span className="relative z-10">Random Review</span>
        </button>

        <button
          onClick={refreshQueue}
          className="flex items-center gap-2 px-8 py-4 bg-bg-surface text-text-primary rounded-xl border border-border font-bold uppercase tracking-wider text-sm hover:bg-bg-elevated hover:border-border-hover transition-all duration-300"
        >
          <RefreshCw className="w-4 h-4 text-text-secondary" />
          <span>Refresh Queue</span>
        </button>
      </div>
    </div>
  );

  // Render stats header
  const renderStats = () => (
    <div className="inline-flex items-center gap-2 px-2 py-1 bg-bg-surface/90 rounded-full border border-border backdrop-blur-md max-w-full">
      <span className="text-[9px] font-mono text-text-secondary tracking-wider whitespace-nowrap">
        <span className="text-text-muted mr-1">CARD</span>
        <strong className="text-text-primary">{currentIndex + 1}</strong>
        <span className="text-text-muted mx-1">/</span>
        <span className="text-text-muted">{queue.length}</span>
      </span>
      <span className="w-px h-3 bg-border" />
      <span className="text-[9px] font-mono text-text-secondary tracking-wider whitespace-nowrap">
        <span className="text-text-muted mr-1">PENDING</span>
        <strong className="text-text-primary">{queue.length}</strong>
      </span>
    </div>
  );

  // Render review card
  const renderReviewCard = () => {
    if (!currentItem) return null;

    return (
      <div className="flex-1 min-h-0 flex flex-col w-full max-w-4xl mx-auto px-4 relative z-10 pb-1 md:pb-3">
        {/* Glass Card */}
        <div className="relative bg-bg-surface/95 backdrop-blur-2xl border border-border rounded-2xl md:rounded-3xl overflow-hidden shadow-2xl flex flex-col min-h-[42vh] md:min-h-[360px] flex-1">
          {/* Top Glow */}
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-accent-primary/0 via-accent-primary/50 to-accent-primary/0 opacity-30" />

          {/* Card Header */}
          <div className="flex items-center justify-between px-4 py-3 md:px-6 md:py-4 border-b border-border/60 bg-bg-surface/90 gap-2">
            <div className="min-w-0">{renderStats()}</div>
            <div className="flex items-center gap-1 md:gap-2 shrink-0">
              <button
                onClick={() => playAudio(currentItem.sentence_text)}
                className="w-7 h-7 md:w-8 md:h-8 rounded-lg flex items-center justify-center bg-bg-surface border border-border text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors"
                title="Play Audio"
              >
                <Volume2 className="w-3.5 h-3.5 md:w-4 md:h-4" />
              </button>
              <button
                onClick={toggleContext}
                disabled={loadingContext}
                className={`
                      w-7 h-7 md:h-8 md:w-auto md:px-3 rounded-lg flex items-center justify-center gap-2 text-[9px] md:text-[10px] font-bold uppercase tracking-wider transition-all border
                      ${
                        showContext
                          ? "bg-accent-primary/10 border-accent-primary/30 text-accent-primary"
                          : "bg-bg-surface border-border text-text-muted hover:text-text-primary hover:bg-bg-elevated"
                      }
                   `}
              >
                {loadingContext ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <BookOpen className="w-3 h-3" />
                )}
                <span className="hidden md:inline">Context</span>
              </button>

              <button
                onClick={handleUndoRedo}
                disabled={isSubmitting || isRandomMode || !undoState}
                className={`
                  w-7 h-7 md:w-auto md:h-8 md:px-2.5 rounded-lg flex items-center justify-center gap-2 text-[9px] md:text-[10px] font-bold uppercase tracking-wider transition-all border
                  ${
                    !isRandomMode && undoState?.mode === "redo"
                      ? "bg-accent-primary/10 border-accent-primary/30 text-accent-primary hover:bg-accent-primary/20"
                      : "bg-bg-surface border-border text-text-muted hover:text-text-primary hover:bg-bg-elevated"
                  }
                  ${isRandomMode || !undoState ? "opacity-45 cursor-not-allowed hover:text-text-muted hover:bg-bg-surface" : ""}
                `}
                title={
                  isRandomMode
                    ? "Undo unavailable in random mode"
                    : undoState
                      ? undoState.mode === "undo"
                        ? "Undo"
                        : "Redo"
                      : "Undo unavailable"
                }
              >
                <RotateCcw
                  className={`w-3 h-3 ${!isRandomMode && undoState?.mode === "redo" ? "scale-x-[-1]" : ""}`}
                />
              </button>

              <button
                onClick={refreshQueue}
                className="w-7 h-7 md:w-8 md:h-8 rounded-lg flex items-center justify-center bg-bg-surface border border-border text-text-muted hover:text-text-primary hover:bg-bg-elevated hover:rotate-180 transition-all duration-500"
                title="Reload Queue"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Context View */}
          <div
            className={`overflow-y-auto custom-scrollbar transition-all duration-500 ease-in-out ${showContext ? "max-h-[50vh] border-b border-border/60" : "max-h-0"}`}
          >
            {contextData && (
              <div className="bg-bg-base p-6 text-sm font-serif leading-relaxed text-text-secondary md:text-base">
                {contextData.previous_sentence && (
                  <p className="mb-4 opacity-50 pl-4 border-l-2 border-transparent">
                    {contextData.previous_sentence}
                  </p>
                )}
                <div className="pl-4 border-l-2 border-semantic-info text-text-primary my-4 py-1 relative">
                  <div className="absolute inset-0 bg-semantic-info/5 -z-10 blur-sm rounded-r-lg" />
                  <HighlightedSentence
                    text={contextData.target_sentence}
                    highlights={currentItem.highlighted_items || []}
                  />
                </div>
                {contextData.next_sentence && (
                  <p className="mt-4 opacity-50 pl-4 border-l-2 border-transparent">
                    {contextData.next_sentence}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Main Sentence View */}
          <div
            ref={sentenceViewportRef}
            className={`flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col items-center relative group min-h-[25vh] md:min-h-[400px] ${
              isSentenceOverflowing
                ? "justify-start px-4 md:px-12 py-2 md:py-4"
                : "justify-start px-4 py-2 md:justify-center md:p-12"
            }`}
          >
            {/* Background Decoration */}
            <div className="absolute inset-0 bg-gradient-radial from-bg-elevated/70 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-1000" />

            <div
              ref={sentenceContentRef}
              className="w-full max-w-3xl relative z-10"
            >
              {(currentItem.highlighted_items?.length ?? 0) > 0 && (
                <div className="flex justify-center mb-3 md:mb-6">
                  <span className="px-3 py-1 rounded-full bg-accent-primary/10 border border-accent-primary/20 text-accent-primary text-[10px] font-mono uppercase tracking-widest flex items-center gap-1.5">
                    <Sparkles className="w-3 h-3" />
                    Tap highlights for definition
                  </span>
                </div>
              )}

              <div
                className={`font-serif text-xl sm:text-2xl md:text-4xl text-text-primary leading-relaxed md:leading-tight text-left transition-opacity duration-300 ${showContext ? "opacity-70" : "opacity-100"}`}
                style={{ hyphens: "auto", overflowWrap: "break-word" }}
                onClick={(e: MouseEvent<HTMLElement>) => {
                  const target = e.target as HTMLElement;
                  const word = target.dataset?.word;
                  const sentence = target.dataset?.sentence;
                  if (!word) return;
                  handleWordClick(
                    word.toLowerCase(),
                    sentence || currentItem.sentence_text,
                  );
                }}
              >
                <SentenceBlock
                  text={currentItem.sentence_text}
                  showHighlights={true}
                  highlightSet={
                    new Set(
                      (currentItem.highlighted_items || []).map((item) =>
                        item.toLowerCase(),
                      ),
                    )
                  }
                  collocations={filteredCollocations}
                />
              </div>
            </div>
          </div>

          {/* Interval Info Footer */}
          <div className="px-6 py-3 border-t border-border/60 bg-bg-surface/90 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <div className="flex flex-wrap items-center justify-center gap-2 text-[10px] font-mono uppercase tracking-widest text-text-muted">
              {currentItem.repetition > 0 ? (
                <>
                  <span className="whitespace-nowrap">
                    Rep: {currentItem.repetition}
                  </span>
                  <span className="w-1 h-1 rounded-full bg-text-muted/40 hidden sm:block" />
                  <span className="whitespace-nowrap">
                    Int: {Math.round(currentItem.interval_days)}d
                  </span>
                </>
              ) : (
                <span>First Review</span>
              )}
            </div>
          </div>
        </div>

        {/* Action Area */}
        {showHelpPanel ? (
          <div className="mt-2 md:mt-6 animate-in slide-in-from-bottom-5 duration-500 pb-1 md:pb-3 flex shrink-0 min-h-0 flex-col">
            <div className="max-h-[34vh] md:max-h-[36vh] overflow-y-auto custom-scrollbar pr-1">
              <ExplanationCard
                simplifiedText={helpContent}
                simplifyStage={helpStage}
                isSimplifying={isLoadingHelp}
                onSimplifiedResponse={handleHelpResponse}
                onRetry={handleRetryHelp}
              />
            </div>

            <div className="mt-3 md:mt-4 flex justify-center">
              <button
                onClick={handleSkipHelp}
                disabled={isSubmitting}
                className="flex items-center gap-2 px-4 py-2 text-text-muted hover:text-text-secondary transition-colors text-xs font-mono uppercase tracking-widest group"
              >
                <SkipForward className="w-3 h-3 group-hover:translate-x-1 transition-transform" />
                <span>Skip for now</span>
              </button>
            </div>
          </div>
        ) : (
          /* Rating Buttons */
          <div className="mt-2 md:mt-6 pb-1 md:pb-6 shrink-0">
            <div className="grid grid-cols-3 gap-2 md:gap-3 rounded-xl md:rounded-2xl border border-border/60 bg-bg-surface/80 p-2 md:p-3 backdrop-blur-xl">
              {RATING_OPTIONS.map((option) => {
                const Icon = option.icon;
                const handleClick =
                  option.quality === 1
                    ? handleForgot
                    : () => handleRating(option.quality);

                let toneStyles = "";

                if (option.quality === 1) {
                  toneStyles =
                    "border-semantic-danger/35 text-semantic-danger bg-semantic-danger/5 hover:bg-semantic-danger/12";
                } else if (option.quality === 3) {
                  toneStyles =
                    "border-accent-primary/35 text-accent-primary bg-accent-primary/5 hover:bg-accent-primary/12";
                } else {
                  toneStyles =
                    "border-semantic-warning/35 text-semantic-warning bg-semantic-warning/5 hover:bg-semantic-warning/12";
                }

                return (
                  <button
                    key={option.quality}
                    onClick={handleClick}
                    disabled={isSubmitting}
                    className={`
                      group inline-flex min-h-[48px] md:min-h-[60px] items-center justify-center gap-1.5 md:gap-2 rounded-lg md:rounded-xl
                      border px-2 py-2 text-[10px] md:text-sm font-bold uppercase tracking-wide transition-all duration-200
                      active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed ${toneStyles}
                    `}
                  >
                    {isSubmitting ? (
                      <Loader2 className="h-4 w-4 animate-spin opacity-60" />
                    ) : (
                      <>
                        <Icon className="h-3.5 w-3.5 md:h-4 md:w-4" />
                        <span className="truncate">{option.label}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-bg-base text-text-primary font-sans flex flex-col">
      <div className="hidden md:block">
        <AppTopNav activeTab="review" />
      </div>

      <div className="relative flex flex-1 min-h-0 w-full flex-col overflow-hidden">
        {/* Background Ambience */}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="absolute inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="absolute inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage: `linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)`,
            backgroundSize: "80px 80px",
          }}
        />

        {/* Header */}
        <header
          className="relative z-20 flex shrink-0 items-center justify-between border-b border-border-default bg-bg-base/90 px-4 pb-3 backdrop-blur-md"
          style={{
            paddingTop: "calc(env(safe-area-inset-top) + 0.75rem)",
            minHeight: "calc(3.5rem + env(safe-area-inset-top))",
          }}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigateBackOr(navigate)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg-surface/95 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>
            <div className="hidden sm:flex flex-col">
              <h1 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-text-primary">
                <Brain className="w-3 h-3 text-accent-primary" />
                Review Queue
              </h1>
            </div>
          </div>
        </header>

        {/* Main content */}
        <main
          className={`flex-1 min-h-0 flex flex-col relative z-10 overflow-hidden pt-2 md:pt-4 ${
            currentEpisode
              ? "pb-[calc(2.8rem+env(safe-area-inset-bottom,0px))] md:pb-4"
              : "pb-[calc(1rem+env(safe-area-inset-bottom,0px))] md:pb-4"
          }`}
          style={{
            WebkitOverflowScrolling: "touch",
          }}
        >
          {loading ? (
            <div className="flex-1 flex flex-col items-center justify-center">
              <div className="relative">
                <div className="absolute inset-0 bg-accent-primary/20 blur-xl rounded-full animate-pulse" />
                <Loader2 className="w-10 h-10 animate-spin text-accent-primary relative z-10" />
              </div>
              <span className="mt-4 text-xs font-mono uppercase tracking-widest text-text-muted">
                Loading Queue...
              </span>
            </div>
          ) : queue.length === 0 ? (
            renderEmptyState()
          ) : (
            renderReviewCard()
          )}
        </main>

        {/* WordInspector */}
        {inspectedWord && (
          <WordInspector
            selectedWord={inspectedWord}
            inspectorData={inspectorData}
            isInspecting={isInspecting}
            onClose={closeInspector}
            onPlayAudio={playAudio}
            onMarkAsKnown={() => {}}
            currentSentenceContext={currentItem?.sentence_text ?? ""}
            contextExplanation={wordExplanation}
            isExplaining={isExplainingWord}
            isPhrase={isPhrase}
            onExplainStyle={changeExplainStyle as unknown as () => void}
            currentStyle={explainStyle}
            generatedImage={generatedImage as null | undefined}
            isGeneratingImage={isGeneratingImage}
            canGenerateImage={!!imagePrompt}
            onGenerateImage={generateImage}
          />
        )}
      </div>
    </div>
  );
};

export default ReviewQueue;
