import type { NativeReadingRendererHandle } from "./native/NativeReadingRenderer";

export {
  getReadingReviewHighlightNavigationTarget,
  getReadingReviewHighlightSentenceIndexes,
  getReadingReviewResumeSentenceIndex,
  getReadingReviewTargetAgenda,
  getReadingReviewTargetStudySets,
} from "@lumoralingo/shared";
export type {
  ReadingReviewAgendaItem,
  ReadingReviewHighlightDirection,
  ReadingReviewStudyTarget,
  ReadingReviewTargetStudySets,
} from "@lumoralingo/shared";

export const jumpToReadingReviewSentence = ({
  renderer,
  sentenceIndex,
  animated = true,
  onSettled,
}: {
  renderer: Pick<NativeReadingRendererHandle, "jumpToSentence"> | null;
  sentenceIndex: number;
  animated?: boolean;
  onSettled?: () => void;
}): boolean => {
  if (!renderer) {
    return false;
  }

  renderer.jumpToSentence(sentenceIndex, {
    animated,
    align: "center",
    preferItemIndex: true,
    onSettled,
  });
  return true;
};
