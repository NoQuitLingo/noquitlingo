import { materialLanguage } from "@noquitlingo/language-core";
import {
  getEpubClientReaderMode,
  type EpubClientReaderMode,
} from "@noquitlingo/shared";
import type { ContentBlock } from "../content/types";

type WebReaderModeInput = {
  sentence_count?: number | null;
  blocks?: ContentBlock[] | null;
  metadata?: {
    content_language?: unknown;
    content_profile?: string | null;
    progress_unit?: string | null;
  } | null;
};

export interface WebReaderChromeState {
  readerMode: EpubClientReaderMode;
  showTextLearningControls: boolean;
  canUseSentenceTracker: boolean;
}

function hasUsableSentences(input: WebReaderModeInput): boolean {
  const explicitCount = Number(input.sentence_count ?? 0);
  if (Number.isFinite(explicitCount) && explicitCount > 0) {
    return true;
  }

  if (!Array.isArray(input.blocks)) {
    return false;
  }

  return input.blocks.some((block) => {
    if (
      (block.type !== "paragraph" && block.type !== "audio_segment") ||
      !Array.isArray(block.sentences)
    ) {
      return false;
    }
    return block.sentences.some(
      (sentence) => typeof sentence === "string" && sentence.trim().length > 0,
    );
  });
}

export function getWebReaderChromeState(
  input: WebReaderModeInput,
): WebReaderChromeState {
  const readerMode = getEpubClientReaderMode(input);
  const hasTextSentences = hasUsableSentences(input);
  const isPageReader = readerMode === "page";
  const showProseControls = !isPageReader && hasTextSentences;

  return {
    readerMode,
    showTextLearningControls:
      showProseControls && !!materialLanguage(input.metadata).learningLanguage,
    canUseSentenceTracker: showProseControls,
  };
}
