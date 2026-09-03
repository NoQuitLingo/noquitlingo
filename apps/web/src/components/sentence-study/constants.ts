/**
 * Sentence Study Constants
 * Shared constants for the SentenceStudy module
 */
import type { MessageKey } from "@lumoralingo/i18n";

// View state machine
export const VIEW_STATES = {
  BOOK_SHELF: "book_shelf",
  ARTICLE_LIST: "article_list",
  STUDYING: "studying",
  COMPLETED: "completed", // Show full article with highlights after completion
};

interface GapTypeInfo {
  id: string;
  messageId: MessageKey;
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
    messageId: "learning:sentenceAssistance.types.vocabulary",
    color: "orange", // For border/text color
    cssClasses: {
      border: "border-category-reading-border",
      bg: "bg-category-reading-bg/10",
      text: "text-category-reading-fg",
    },
  },
  grammar: {
    id: "grammar",
    messageId: "learning:sentenceAssistance.types.grammar",
    color: "blue",
    cssClasses: {
      border: "border-category-sentenceStudy-border",
      bg: "bg-category-sentenceStudy-bg/10",
      text: "text-category-sentenceStudy-fg",
    },
  },
  meaning: {
    id: "meaning",
    messageId: "learning:sentenceAssistance.types.meaning",
    color: "amber",
    cssClasses: {
      border: "border-category-dictionary-border",
      bg: "bg-category-dictionary-bg/10",
      text: "text-category-dictionary-fg",
    },
  },
  both: {
    id: "both",
    messageId: "learning:sentenceAssistance.types.both",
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
    messageId: "learning:sentenceAssistance.types.structure",
    color: "blue",
    cssClasses: {
      border: "border-category-sentenceStudy-border",
      bg: "bg-category-sentenceStudy-bg/10",
      text: "text-category-sentenceStudy-fg",
    },
  },
  fundamental: {
    id: "fundamental",
    messageId: "learning:sentenceAssistance.types.fundamental",
    color: "red",
    cssClasses: {
      border: "border-category-podcast-border",
      bg: "bg-category-podcast-bg/10",
      text: "text-category-podcast-fg",
    },
  },
  collocation: {
    id: "collocation",
    messageId: "learning:sentenceAssistance.types.collocation",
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
      messageId: "learning:sentenceAssistance.types.sentence",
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
