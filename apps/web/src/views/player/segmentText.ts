import type { AudioSegment } from "@noquitlingo/shared";
import type {
  ContentBlock,
  ContentBundle,
} from "../../components/content/types";

interface SegmentTextLike {
  text?: string | null;
  sentences?: string[] | null;
}

export function getSegmentSentences(segment: SegmentTextLike): string[] {
  const normalizedSentences = Array.isArray(segment.sentences)
    ? segment.sentences.filter(
        (sentence): sentence is string =>
          typeof sentence === "string" && sentence.trim().length > 0,
      )
    : [];

  if (normalizedSentences.length > 0) {
    return normalizedSentences;
  }

  const fallbackText =
    typeof segment.text === "string" ? segment.text.trim() : "";
  return fallbackText ? [segment.text as string] : [];
}

/** Keep word offsets attached to the exact text, before shifting subtitle times. */
export function buildAudioSegments(
  blocks: ContentBlock[] | undefined,
  sourceType: ContentBundle["source_type"] | undefined,
): AudioSegment[] {
  return (blocks ?? [])
    .filter((block) => block.type === "audio_segment")
    .map((block, index) => {
      const text = block.text ?? "";
      const sentences = getSegmentSentences(block);
      return {
        index,
        text,
        sentences,
        startTime: block.start_time ?? 0,
        endTime: block.end_time ?? 0,
        timedSpans:
          sourceType === "podcast" &&
          sentences.length === 1 &&
          sentences[0] === text
            ? block.timed_spans
            : undefined,
      };
    });
}

export function getPrimarySegmentText(segment: SegmentTextLike): string {
  return getSegmentSentences(segment)[0] || "";
}
