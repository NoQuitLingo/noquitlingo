import { materialLanguage } from "@lumoralingo/language-core";
import {
  getEpubClientReaderMode,
  type EpubClientReaderMode,
} from "@lumoralingo/shared";

type MobileReaderBlock = {
  type?: string | null;
  sentences?: unknown;
  image_path?: string | null;
};

type MobileReaderModeInput =
  | {
      blocks?: MobileReaderBlock[] | null;
      sentence_count?: number | null;
      metadata?: Record<string, unknown> | null;
    }
  | null
  | undefined;

export interface MobileReaderChromeState {
  readerMode: EpubClientReaderMode;
  showTextLearningControls: boolean;
  canUseSentenceTracker: boolean;
}

function hasUsableSentences(input: MobileReaderModeInput): boolean {
  if (!input) {
    return false;
  }

  const explicitCount = Number(input.sentence_count ?? 0);
  if (Number.isFinite(explicitCount) && explicitCount > 0) {
    return true;
  }

  if (!Array.isArray(input.blocks)) {
    return false;
  }

  return input.blocks.some((block) => {
    if (block.type !== "paragraph" || !Array.isArray(block.sentences)) {
      return false;
    }
    return block.sentences.some(
      (sentence) => typeof sentence === "string" && sentence.trim().length > 0,
    );
  });
}

export function getMobileReaderChromeState(
  input: MobileReaderModeInput,
): MobileReaderChromeState {
  if (!input) {
    return {
      readerMode: "prose",
      showTextLearningControls: false,
      canUseSentenceTracker: false,
    };
  }

  const metadata = input.metadata as
    | { content_profile?: string | null; progress_unit?: string | null }
    | null
    | undefined;
  const readerMode = getEpubClientReaderMode({
    blocks: input.blocks,
    sentence_count: input.sentence_count,
    metadata,
  });
  const showProseControls = readerMode !== "page" && hasUsableSentences(input);

  return {
    readerMode,
    showTextLearningControls:
      showProseControls && !!materialLanguage(input.metadata).learningLanguage,
    canUseSentenceTracker: showProseControls,
  };
}
