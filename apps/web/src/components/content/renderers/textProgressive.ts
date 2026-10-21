import { getMathImageCompanion } from "@lumoralingo/shared";
import type { ContentBlock } from "../types";

export function sliceBlocksForVisibleCount(
  blocks: ContentBlock[],
  visibleCount: number,
): ContentBlock[] {
  const safeVisibleCount = Math.max(0, Math.floor(visibleCount));
  const visibleBlocks: ContentBlock[] = [];
  let globalSentenceIndex = 0;

  for (const block of blocks) {
    if (block.type === "paragraph") {
      const paragraphSentences = block.sentences || [];
      const paragraphStart = globalSentenceIndex;
      const paragraphLength = paragraphSentences.length;
      globalSentenceIndex += paragraphLength;

      if (paragraphLength === 0) {
        // Preformatted and other presentation-only blocks intentionally have
        // no learning-sentence anchors, but they are still reading content.
        if (block.text && safeVisibleCount >= globalSentenceIndex) {
          visibleBlocks.push(block);
        }
        continue;
      }

      const visibleInParagraph = Math.min(
        Math.max(safeVisibleCount - paragraphStart, 0),
        paragraphLength,
      );

      if (visibleInParagraph <= 0) {
        break;
      }

      visibleBlocks.push({
        ...block,
        sentences: paragraphSentences.slice(0, visibleInParagraph),
        // A publisher image belongs after the complete formula, not an early
        // progressive prefix. Live text/ranges remain the original block's.
        ...(visibleInParagraph < paragraphLength && getMathImageCompanion(block)
          ? {
              image_path: undefined,
              image_width: undefined,
              image_height: undefined,
            }
          : {}),
      });
      continue;
    }

    if (safeVisibleCount < globalSentenceIndex) {
      break;
    }

    visibleBlocks.push(block);
  }

  return visibleBlocks;
}
