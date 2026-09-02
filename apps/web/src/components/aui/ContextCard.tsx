/**
 * ContextCard - AUI-compatible pure presentation component for context resources
 *
 * This component receives all data via props and emits actions via callbacks.
 * It should be registered in the AUI registry and rendered by AUIStreamHydrator.
 */
import { useState, useRef, useEffect } from "react";
import {
  Volume2,
  VolumeX,
  Check,
  Loader2,
  BookOpen,
  Languages,
} from "lucide-react";
import { TtsPlaybackSession } from "../../utils/ttsAudio";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { getSafeResourceLabel } from "../../utils/safeResourceLabel";

type ContextStatus = "unseen" | "learning" | "mastered";

interface ContextCardProps {
  id: number | string;
  word: string;
  text_content: string;
  translation?: string;
  source?: string;
  status?: ContextStatus;
  grammar_pattern?: string;
  show_actions?: boolean;
  compact?: boolean;
  onStatusChange?: (contextId: number | string, status: ContextStatus) => void;
  onAction?: (action: string, payload: Record<string, unknown>) => void;
  onViewDictionary?: (word: string) => void;
}

interface HighlightedTextProps {
  text: string;
  word: string;
}

// Status badge styles
const STATUS_STYLES: Record<ContextStatus, string> = {
  unseen: "bg-text-muted/20 text-text-muted border-text-muted/30",
  learning:
    "bg-status-warning-fg/20 text-status-warning-fg border-status-warning-fg/30",
  mastered:
    "bg-action-primary-bg/20 text-action-primary-bg border-action-primary-bg/30",
};

const STATUS_LABELS: Record<ContextStatus, string> = {
  unseen: "Unseen",
  learning: "Learning",
  mastered: "Mastered",
};

/**
 * Highlight the target word in text content
 */
const HighlightedText = ({ text, word }: HighlightedTextProps) => {
  if (!word || !text) return <span>{text}</span>;

  // Create regex to match word and common forms
  const wordLower = word.toLowerCase();
  const patterns = [
    word,
    wordLower,
    word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
    // Common morphological forms
    wordLower + "s",
    wordLower + "ed",
    wordLower + "ing",
    wordLower + "d",
    wordLower + "es",
    wordLower + "er",
    wordLower + "est",
  ].filter((v, i, a) => a.indexOf(v) === i); // dedupe

  const regex = new RegExp(`\\b(${patterns.join("|")})\\b`, "gi");
  const parts = text.split(regex);

  return (
    <span>
      {parts.map((part, i) => {
        const isMatch = patterns.some(
          (p) => part.toLowerCase() === p.toLowerCase(),
        );
        return isMatch ? (
          <mark
            key={i}
            className="bg-category-review-bg/30 text-category-review-bg px-0.5 rounded font-semibold"
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
    </span>
  );
};

/**
 * ContextCard - Display a single context resource
 */
const ContextCard = ({
  id,
  word,
  text_content,
  translation, // New: Chinese translation
  source = "Unknown",
  status = "unseen",
  grammar_pattern, // New: e.g., "VERB noun"
  show_actions = true,
  compact = false,
  onStatusChange,
  onAction,
  onViewDictionary, // callback to open dictionary modal
}: ContextCardProps) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  // Local state for status - allows UI updates without backend
  const [localStatus, setLocalStatus] = useState<ContextStatus>(status);
  const [showTranslation, setShowTranslation] = useState(false);
  const audioSessionRef = useRef(new TtsPlaybackSession());
  const sourceLabel = getSafeResourceLabel(source) || "Source";

  useEffect(() => {
    const audioSession = audioSessionRef.current;
    return () => {
      audioSession.stop();
    };
  }, []);

  // Play TTS audio
  const handlePlayAudio = async () => {
    if (isPlaying) {
      audioSessionRef.current?.stop();
      setIsPlaying(false);
      return;
    }

    setIsLoadingAudio(true);
    setAudioError(null);
    try {
      const playback = await audioSessionRef.current!.play(text_content);

      playback.audio.onplay = () => {
        setIsPlaying(true);
        setIsLoadingAudio(false);
      };
      playback.audio.onended = () => {
        playback.release();
        setIsPlaying(false);
      };
      playback.audio.onerror = () => {
        playback.release();
        reportWebActionFailure(
          { code: "context_card_media_error" },
          { operation: "aui.context_card.audio.play" },
        );
        setAudioError("We couldn't play this audio. Try again.");
        setIsPlaying(false);
        setIsLoadingAudio(false);
      };
      setIsPlaying(!playback.audio.paused);
      setIsLoadingAudio(false);

      // Emit AUI action
      onAction?.("audio_played", { context_id: id, word });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      const feedback = resolveWebActionFailure(
        error,
        {
          title: "Audio unavailable",
          message:
            error instanceof Error && error.name === "NotAllowedError"
              ? "Your browser blocked audio. Check audio permissions and try again."
              : "We couldn't play this audio. Try again.",
        },
        { operation: "aui.context_card.audio.play" },
      );
      setAudioError(feedback.message);
      setIsLoadingAudio(false);
    }
  };

  // Handle status change - update local state and notify parent
  const handleStatusChange = (newStatus: ContextStatus) => {
    const oldStatus = localStatus;
    setLocalStatus(newStatus); // Update local UI immediately

    // Notify parent via callback (parent handles transport dispatch)
    onStatusChange?.(id, newStatus);
    onAction?.("status_changed", {
      context_id: id,
      old_status: oldStatus,
      new_status: newStatus,
      word,
    });
  };

  // Handle view dictionary
  const handleViewDictionary = () => {
    onViewDictionary?.(word);
    onAction?.("view_dictionary", { word, source });
  };

  // Get next status in cycle
  const getNextStatus = () => {
    const cycle: ContextStatus[] = ["unseen", "learning", "mastered"];
    const currentIndex = cycle.indexOf(localStatus);
    return cycle[(currentIndex + 1) % cycle.length];
  };

  return (
    <div
      className={`
      relative border rounded-lg
      bg-surface-raised border-border
      hover:border-text-secondary transition-colors
      ${compact ? "p-3" : "p-4"}
    `}
    >
      {/* Header Row: Source/Grammar + Status */}
      <div className="flex items-center justify-between mb-2 gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-mono text-text-muted uppercase tracking-wider">
            {sourceLabel}
          </span>
          {grammar_pattern && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-status-info-fg/10 text-status-info-fg/70 font-mono">
              {grammar_pattern}
            </span>
          )}
        </div>

        <button
          onClick={() => handleStatusChange(getNextStatus())}
          className={`
            text-xs px-2 py-0.5 rounded-full border
            transition-all cursor-pointer
            hover:scale-105 active:scale-95
            ${STATUS_STYLES[localStatus]}
          `}
          title={`Click to change (currently: ${STATUS_LABELS[localStatus]})`}
        >
          {STATUS_LABELS[localStatus]}
        </button>
      </div>

      {/* Text content with highlighted word */}
      <p
        className={`
        text-text-primary leading-relaxed
        ${compact ? "text-sm" : "text-base"}
      `}
      >
        <HighlightedText text={text_content} word={word} />
      </p>

      {/* Translation (Chinese) - Hidden by default */}
      {translation && (
        <div className="mt-1.5">
          {showTranslation ? (
            <p
              className="text-sm text-text-secondary italic cursor-pointer hover:text-text-primary transition-colors"
              onClick={() => setShowTranslation(false)}
              title="Click to hide"
            >
              {translation}
            </p>
          ) : (
            <button
              onClick={() => setShowTranslation(true)}
              className="flex items-center gap-1.5 text-xs text-text-muted hover:text-text-secondary transition-colors mt-1"
            >
              <Languages className="w-3 h-3" />
              <span>Show Translation</span>
            </button>
          )}
        </div>
      )}

      {audioError ? (
        <p role="alert" className="mt-3 text-sm text-status-error-fg">
          {audioError}
        </p>
      ) : null}

      {/* Actions */}
      {show_actions && (
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-border flex-wrap">
          {/* Play audio button */}
          <button
            onClick={handlePlayAudio}
            disabled={isLoadingAudio}
            className={`
              flex items-center gap-1.5 px-3 py-1.5 rounded
              text-sm font-mono transition-all
              ${
                isPlaying
                  ? "bg-status-info-fg/20 text-status-info-fg border border-status-info-fg/30"
                  : "bg-surface-raised border border-border text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
              }
              disabled:opacity-50
            `}
          >
            {isLoadingAudio ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isPlaying ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
            <span>{isPlaying ? "Stop" : "Listen"}</span>
          </button>

          {/* View in Dictionary button */}
          <button
            onClick={handleViewDictionary}
            className="
              flex items-center gap-1.5 px-3 py-1.5 rounded
              text-sm font-mono transition-all
              bg-surface-raised border border-border text-text-muted hover:bg-surface-raisedHover hover:text-text-primary
            "
          >
            <BookOpen className="w-4 h-4" />
            <span>Dictionary</span>
          </button>

          {/* Quick "mastered" button */}
          {localStatus !== "mastered" && (
            <button
              onClick={() => handleStatusChange("mastered")}
              className="
                flex items-center gap-1.5 px-3 py-1.5 rounded
                text-sm font-mono transition-all
                bg-action-primary-bg/10 text-action-primary-bg
                hover:bg-action-primary-bg/20 border border-action-primary-bg/20
              "
            >
              <Check className="w-4 h-4" />
              <span>Got it</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default ContextCard;
