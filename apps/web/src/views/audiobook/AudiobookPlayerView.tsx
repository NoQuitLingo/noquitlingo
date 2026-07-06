/**
 * AudiobookPlayerView - Play an audiobook with subtitle sync
 * Uses the AudioContentRenderer from the content adapter system.
 * Supports multi-track audiobooks with track selector.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { ChevronLeft, Loader2, List, PanelRight, X } from "lucide-react";
import {
  rendererRegistry,
  initializeRenderers,
} from "../../components/content";
import WordInspector from "../../components/reading/WordInspector";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import type { LookupOrigin } from "@lumoralingo/shared";
import { useToast } from "../../components/ui/Toast";
import {
  getAudiobook,
  getAudiobookProgress,
  saveAudiobookProgress,
  transcribeAudiobook,
} from "../../api/audiobook";
import { apiPut } from "../../api/auth";
import { useGlobalState } from "../../context/GlobalContext";
import { getUnfamiliarItems } from "../../api/client";
import { shouldShowAudiobookLoader } from "./loadingState";
import { navigateToAudiobookLibrary } from "../../utils/navigation";
import {
  playAuthenticatedTts,
  stopAndReleaseTts,
  type TtsPlaybackHandle,
} from "../../utils/ttsAudio";

export interface AudiobookTrack {
  index: number;
  title: string;
  start_time?: number;
}

export interface AudiobookBundle {
  id?: string;
  title?: string;
  metadata?: {
    tracks?: AudiobookTrack[];
    track_count?: number;
  };
}

interface RendererLike {
  render: (props: {
    bundle: AudiobookBundle;
    showHighlights: boolean;
    studyWordSet?: Set<string>;
    studyPhraseSet?: Set<string>;
    knownWords?: Set<string>;
    onWordClick: (word: string, sentence: string) => void;
    onTranscribe: () => void;
    isTranscribing: boolean;
  }) => ReactNode;
}

export interface AudiobookPlayerShellProps {
  title?: string;
  tracks: AudiobookTrack[];
  trackCount?: number;
  currentTrack: number;
  showTrackList: boolean;
  isLoading: boolean;
  error?: string | null;
  content?: ReactNode;
  inspector?: ReactNode;
  onBack: () => void;
  onToggleTrackList: () => void;
  onCloseTrackList: () => void;
  onTrackChange: (trackIndex: number) => void;
}

// Initialize renderers on load
initializeRenderers();

export default function AudiobookPlayerView() {
  const { bookId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const currentTrack = parseInt(searchParams.get("track") || "0", 10);

  const [bundle, setBundle] = useState<AudiobookBundle | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showTrackList, setShowTrackList] = useState(true); // Default to open on desktop
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [globalStudyWordSet, setGlobalStudyWordSet] = useState<Set<string>>(
    new Set(),
  );
  const [globalStudyPhraseSet, setGlobalStudyPhraseSet] = useState<Set<string>>(
    new Set(),
  );
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const inspectorAudioRef = useRef<TtsPlaybackHandle | null>(null);
  const { addToast } = useToast();
  const {
    state: { settings },
  } = useGlobalState();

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

  // Fetch audiobook content
  useEffect(() => {
    const fetchAudiobook = async () => {
      if (!bookId) return;
      setIsLoading(true);
      setError(null);
      try {
        const data = await getAudiobook(bookId, currentTrack);
        setBundle(data);
      } catch (err: unknown) {
        if (err instanceof Error) {
          setError(err.message);
        } else {
          setError("Unknown error");
        }
      } finally {
        setIsLoading(false);
      }
    };

    if (bookId) {
      fetchAudiobook();
    }
  }, [bookId, currentTrack]);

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
          "[AudiobookPlayer] Failed to load global highlights:",
          fetchError,
        );
        setGlobalStudyWordSet(new Set());
        setGlobalStudyPhraseSet(new Set());
      });

    return () => {
      cancelled = true;
    };
  }, [bookId, currentTrack]);

  // Handle word click
  const handleWordClick = useCallback(
    (word: string, sentence: string, lookupOrigin?: LookupOrigin) => {
      const cleanWord = word.toLowerCase().trim();
      if (!cleanWord) return;
      const sourceId = bookId ? `audiobook:${bookId}:${currentTrack}` : null;
      hookHandleWordClick(cleanWord, sentence, undefined, {
        sourceType: "audiobook",
        sourceId,
      }, lookupOrigin);
    },
    [bookId, currentTrack, hookHandleWordClick],
  );

  const handlePlayInspectorAudio = useCallback((text: string) => {
    if (!text) return;
    playAuthenticatedTts(text, inspectorAudioRef.current)
      .then((handle) => {
        inspectorAudioRef.current = handle;
      })
      .catch((error) => {
        console.error("[AudiobookPlayer] Failed to play pronunciation:", error);
      });
  }, []);

  useEffect(() => {
    return () => {
      stopAndReleaseTts(inspectorAudioRef.current);
      inspectorAudioRef.current = null;
    };
  }, []);

  const handleMarkWordAsKnown = useCallback(
    async (word: string) => {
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
        console.error("[AudiobookPlayer] Failed to mark word as known:", error);
        addToast("Failed to sync status to server", "error");
      }
    },
    [addToast, closeInspector],
  );

  // Handle track change
  const handleTrackChange = useCallback(
    (trackIndex: number) => {
      const nextSearchParams = new URLSearchParams(searchParams);
      nextSearchParams.set("track", trackIndex.toString());
      setSearchParams(nextSearchParams, { replace: true });
      // Only close track list on mobile (< lg breakpoint)
      if (window.innerWidth < 1024) {
        setShowTrackList(false);
      }
    },
    [searchParams, setSearchParams],
  );

  // Handle transcription
  const handleTranscribe = useCallback(async () => {
    if (!bundle) return;
    if (!bookId) return;
    setIsTranscribing(true);
    try {
      await transcribeAudiobook(
        bookId,
        currentTrack,
        true,
        settings.transcriptionRemoteUrl,
      );
      addToast(
        "Transcription started. This may take a few minutes.",
        "success",
      );
    } catch (err: unknown) {
      console.error("Transcription failed:", err);
      if (err instanceof Error) {
        addToast(err.message || "Failed to start transcription", "error");
      } else {
        addToast("Failed to start transcription", "error");
      }
    } finally {
      setIsTranscribing(false);
    }
  }, [bookId, currentTrack, bundle, addToast, settings.transcriptionRemoteUrl]);

  useEffect(() => {
    if (!bookId) return;

    let cancelled = false;
    const markCasualMode = async () => {
      try {
        const progress = (await getAudiobookProgress(bookId)) as {
          position_seconds?: number;
          duration_seconds?: number;
          is_finished?: boolean;
        };
        if (cancelled) return;

        await saveAudiobookProgress(bookId, {
          track_index: currentTrack,
          position_seconds: Math.max(0, Number(progress.position_seconds || 0)),
          duration_seconds: Math.max(0, Number(progress.duration_seconds || 0)),
          is_finished: Boolean(progress.is_finished),
          last_mode: "casual",
        });
      } catch (error) {
        console.warn("[AudiobookPlayer] Failed to mark casual mode:", error);
      }
    };

    void markCasualMode();

    return () => {
      cancelled = true;
    };
  }, [bookId, currentTrack]);

  // Get renderer for the bundle
  const renderer = bundle
    ? (rendererRegistry.getRendererForBundle(
        bundle as unknown as never,
      ) as RendererLike | null)
    : null;

  // Extract tracks from metadata
  const tracks = bundle?.metadata?.tracks || [];
  const trackCount = bundle?.metadata?.track_count || 0;
  const isCurrentBookBundle = Boolean(
    bundle?.id && bookId && bundle.id.startsWith(`audiobook:${bookId}:`),
  );
  const showLoader = shouldShowAudiobookLoader(
    isLoading,
    Boolean(bundle),
    isCurrentBookBundle,
  );

  const renderedContent = renderer
    ? renderer.render({
        bundle: bundle as AudiobookBundle,
        showHighlights: true,
        studyWordSet: globalStudyWordSet,
        studyPhraseSet: globalStudyPhraseSet,
        knownWords: sessionKnownWords,
        onWordClick: handleWordClick,
        onTranscribe: handleTranscribe,
        isTranscribing: isTranscribing,
      })
    : null;

  const inspectorContent = selectedWord ? (
    <WordInspector
      selectedWord={selectedWord}
      isPhrase={isPhrase}
      isInspecting={isInspecting}
      inspectorData={inspectorData}
      onPlayAudio={handlePlayInspectorAudio}
      onMarkAsKnown={handleMarkWordAsKnown}
      onLookupTerm={(term, origin) =>
        handleWordClick(term, currentSentenceContext || "", origin)
      }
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
  ) : null;

  return (
    <AudiobookPlayerShell
      title={bundle?.title}
      tracks={tracks}
      trackCount={trackCount}
      currentTrack={currentTrack}
      showTrackList={showTrackList}
      isLoading={showLoader}
      error={error}
      content={renderedContent}
      inspector={inspectorContent}
      onBack={() => navigateToAudiobookLibrary(navigate)}
      onToggleTrackList={() => setShowTrackList(!showTrackList)}
      onCloseTrackList={() => setShowTrackList(false)}
      onTrackChange={handleTrackChange}
    />
  );
}

export function AudiobookPlayerShell({
  title,
  tracks,
  trackCount: trackCountProp,
  currentTrack,
  showTrackList,
  isLoading,
  error,
  content,
  inspector,
  onBack,
  onToggleTrackList,
  onCloseTrackList,
  onTrackChange,
}: AudiobookPlayerShellProps) {
  const trackCount = trackCountProp ?? tracks.length;

  return (
    <div className="h-safe-viewport-titlebar flex flex-col bg-surface-canvas text-text-primary">
      {/* Header */}
      <header className="z-50 flex h-14 shrink-0 items-center border-b border-border-subtle bg-surface-canvas/80 px-4 backdrop-blur-xl">
        <button
          onClick={onBack}
          className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-text-secondary transition-colors hover:bg-surface-raised hover:text-text-primary"
        >
          <ChevronLeft className="w-4 h-4 transition-transform group-hover:-translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-widest">
            Library
          </span>
        </button>

        {title && (
          <h1 className="ml-4 text-sm font-semibold truncate flex-1">
            {title}
          </h1>
        )}

        {/* Track List Toggle (Sidebar) */}
        {trackCount > 1 && (
          <button
            onClick={onToggleTrackList}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border transition-colors ml-4 ${
              showTrackList
                ? "bg-action-primary-bg/10 border-action-primary-bg/20 text-action-primary-bg"
                : "bg-surface-raised border-border-default hover:bg-surface-card text-text-secondary"
            }`}
            title="Toggle Chapter List"
          >
            <PanelRight className="w-4 h-4" />
            <span className="text-xs font-medium hidden sm:inline">
              Chapters
            </span>
          </button>
        )}
      </header>

      {/* Content */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Main content area */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          {isLoading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
            </div>
          ) : error ? (
            <div className="flex-1 flex items-center justify-center text-text-muted">
              <div className="text-center">
                <p className="text-lg mb-2">Failed to load audiobook</p>
                <p className="text-sm">{error}</p>
              </div>
            </div>
          ) : content ? (
            content
          ) : (
            <div className="flex-1 flex items-center justify-center text-text-muted">
              <p>No renderer available for this content type</p>
            </div>
          )}
        </div>

        {/* Track List Sidebar */}
        {trackCount > 1 && showTrackList && (
          <div className="absolute inset-y-0 right-0 z-10 flex w-72 shrink-0 flex-col border-l border-border-default bg-surface-card shadow-2xl lg:static lg:inset-auto lg:w-80 lg:shadow-none">
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle p-3 lg:p-4">
              <h2 className="text-xs lg:text-sm font-semibold flex items-center gap-2">
                <List className="w-3.5 h-3.5 lg:w-4 lg:h-4 text-action-primary-bg" />
                Chapters
              </h2>
              <button
                onClick={onCloseTrackList}
                className="rounded-md p-1 hover:bg-surface-raised lg:hidden"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 lg:p-2">
              {tracks.map((track: AudiobookTrack) => (
                <button
                  key={track.index}
                  onClick={() => onTrackChange(track.index)}
                  className={`w-full px-2.5 py-2 lg:px-3 lg:py-3 text-left rounded-lg mb-1 transition-all flex items-start gap-2 lg:gap-3 group ${
                    track.index === currentTrack
                      ? "bg-action-primary-bg/10 text-action-primary-bg ring-1 ring-action-primary-bg/20"
                      : "text-text-secondary hover:bg-surface-raised hover:text-text-primary"
                  }`}
                >
                  <span
                    className={`text-[10px] lg:text-xs font-mono mt-0.5 shrink-0 ${
                      track.index === currentTrack
                        ? "text-action-primary-bg/60"
                        : "text-text-muted group-hover:text-text-secondary"
                    }`}
                  >
                    {String(track.index + 1).padStart(2, "0")}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs lg:text-sm font-medium leading-snug truncate">
                      {track.title}
                    </div>
                    {track.start_time !== undefined && (
                      <div className="text-[10px] lg:text-xs opacity-50 mt-0.5 lg:mt-1">
                        {formatTime(track.start_time)}
                      </div>
                    )}
                  </div>
                  {track.index === currentTrack && (
                    <div className="w-1.5 h-1.5 lg:w-2 lg:h-2 rounded-full bg-action-primary-bg mt-1 lg:mt-1.5 shrink-0 animate-pulse" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Word Inspector Sidebar */}
        {inspector && (
          <div className="absolute inset-y-0 right-0 z-20 w-96 shrink-0 overflow-y-auto border-l border-border-default bg-surface-card shadow-2xl">
            {inspector}
          </div>
        )}
      </div>
    </div>
  );
}

// Helper for time formatting
function formatTime(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0)
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
