/**
 * Sentence Study Constants
 * Shared constants for the SentenceStudy module
 */

// View state machine
export const VIEW_STATES = {
  BOOK_SHELF: "book_shelf",
  ARTICLE_LIST: "article_list",
  OVERVIEW: "overview", // Show article overview before studying
  STUDYING: "studying",
  COMPLETED: "completed", // Show full article with highlights after completion
};

interface GapTypeInfo {
  id: string;
  label: string;
  shortLabel: string;
  desc?: string;
  color: string;
  cssClasses: {
    border: string;
    bg: string;
    text: string;
  };
}

/**
 * Gap Type Definitions - SINGLE SOURCE OF TRUTH
 * All gap type related metadata centralized here for easy maintenance.
 * Used by: StudyingView, CompletedView, SentenceInspector, ReviewQueue, PerformanceReport
 */
export const GAP_TYPES: Record<string, GapTypeInfo> = {
  vocabulary: {
    id: "vocabulary",
    label: "📖 Words",
    shortLabel: "Words",
    desc: "Difficult words",
    color: "orange", // For border/text color
    cssClasses: {
      border: "border-category-reading-border",
      bg: "bg-category-reading-bg/10",
      text: "text-category-reading-fg",
    },
  },
  grammar: {
    id: "grammar",
    label: "🔧 Structure",
    shortLabel: "Structure",
    desc: "Sentence structure",
    color: "blue",
    cssClasses: {
      border: "border-category-sentenceStudy-border",
      bg: "bg-category-sentenceStudy-bg/10",
      text: "text-category-sentenceStudy-fg",
    },
  },
  meaning: {
    id: "meaning",
    label: "🧩 Context",
    shortLabel: "Context",
    desc: "Overall meaning",
    color: "amber",
    cssClasses: {
      border: "border-category-dictionary-border",
      bg: "bg-category-dictionary-bg/10",
      text: "text-category-dictionary-fg",
    },
  },
  both: {
    id: "both",
    label: "🤯 Everything",
    shortLabel: "Everything",
    desc: "I have no clue",
    color: "red",
    cssClasses: {
      border: "border-category-podcast-border",
      bg: "bg-category-podcast-bg/10",
      text: "text-category-podcast-fg",
    },
  },
  // Backend-only types (mapped from user choices or other logic)
  structure: {
    id: "structure",
    label: "🔧 Structure",
    shortLabel: "Structure",
    color: "blue",
    cssClasses: {
      border: "border-category-sentenceStudy-border",
      bg: "bg-category-sentenceStudy-bg/10",
      text: "text-category-sentenceStudy-fg",
    },
  },
  fundamental: {
    id: "fundamental",
    label: "🤯 Everything",
    shortLabel: "Everything",
    color: "red",
    cssClasses: {
      border: "border-category-podcast-border",
      bg: "bg-category-podcast-bg/10",
      text: "text-category-podcast-fg",
    },
  },
  collocation: {
    id: "collocation",
    label: "🔗 Collocation",
    shortLabel: "Collocation",
    color: "cyan",
    cssClasses: {
      border: "border-action-info-bg",
      bg: "bg-action-info-bg/10",
      text: "text-action-info-bg",
    },
  },
};

// Helper: Get gap type info (with fallback)
export const getGapTypeInfo = (type: string) => {
  // Handle mapped types (grammar -> structure in DB)
  if (type === "grammar") return GAP_TYPES.grammar;

  // Direct lookup
  return (
    GAP_TYPES[type] || {
      id: type,
      label: type,
      shortLabel: type,
      color: "yellow",
      cssClasses: {
        border: "border-category-voice-border",
        bg: "bg-category-voice-bg/10",
        text: "text-category-voice-fg",
      },
    }
  );
};

// Difficulty choices for UI (preserve order)
export const DIFFICULTY_CHOICES = [
  GAP_TYPES.vocabulary,
  GAP_TYPES.grammar,
  GAP_TYPES.meaning,
  GAP_TYPES.both,
];

// Helper: Extract flat list of sentences from blocks
export const extractSentencesFromBlocks = (
  blocks: Array<{ type?: string; sentences?: string[] }> | null | undefined,
) => {
  if (!blocks || blocks.length === 0) return [];
  const sentences: Array<{
    text: string;
    blockIndex: number;
    sentenceIndex: number;
  }> = [];
  blocks.forEach((block, blockIdx) => {
    if (block.type === "paragraph" && block.sentences) {
      block.sentences.forEach((sentence, sentIdx) => {
        sentences.push({
          text: sentence,
          blockIndex: blockIdx,
          sentenceIndex: sentIdx,
        });
      });
    }
  });
  return sentences;
};
