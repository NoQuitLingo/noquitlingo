export interface PlayerSentenceSegment {
  index: number;
  text: string;
  sentences: string[];
}

interface PlayerSentenceEntry {
  segmentIndex: number;
  sentence: string;
}

export function buildPlayerSentenceSequence(
  segments: PlayerSentenceSegment[],
): PlayerSentenceEntry[] {
  return segments.flatMap((segment) => {
    const segmentSentences =
      segment.sentences.length > 0 ? segment.sentences : [segment.text];

    return segmentSentences
      .map((sentence) => sentence.trim())
      .filter(Boolean)
      .map((sentence) => ({
        segmentIndex: segment.index,
        sentence,
      }));
  });
}

export function resolveAdjacentSentenceContext(
  segments: PlayerSentenceSegment[],
  activeSegmentIndex: number,
  sentence: string,
) {
  const normalizedSentence = sentence.trim();
  if (!normalizedSentence) {
    return {
      prevSentence: null,
      nextSentence: null,
    };
  }

  const sequence = buildPlayerSentenceSequence(segments);
  const matches = sequence
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.sentence === normalizedSentence);

  if (matches.length === 0) {
    return {
      prevSentence: null,
      nextSentence: null,
    };
  }

  matches.sort((left, right) => {
    const leftDistance = Math.abs(left.entry.segmentIndex - activeSegmentIndex);
    const rightDistance = Math.abs(
      right.entry.segmentIndex - activeSegmentIndex,
    );
    if (leftDistance !== rightDistance) {
      return leftDistance - rightDistance;
    }

    return right.index - left.index;
  });

  const targetIndex = matches[0].index;
  return {
    prevSentence: targetIndex > 0 ? sequence[targetIndex - 1].sentence : null,
    nextSentence:
      targetIndex < sequence.length - 1
        ? sequence[targetIndex + 1].sentence
        : null,
  };
}
