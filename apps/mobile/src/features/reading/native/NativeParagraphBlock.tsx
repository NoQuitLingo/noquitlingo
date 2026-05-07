import React from "react";
import { View } from "react-native";
import type { Collocation } from "@lumoralingo/shared";
import { NativeSentence } from "./NativeSentence";
import type { NativeParagraphNode } from "./types";

const emptyCollocations: Collocation[] = [];

interface NativeParagraphBlockProps {
  node: NativeParagraphNode;
  richSentenceWindow?: {
    centerIndex: number | null;
    before: number;
    after: number;
  } | null;
  showHighlights?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, unknown>;
  getCollocations?: (sentence: string) => Collocation[];
  onSentenceLayout?: (
    sentenceIndex: number,
    localY: number,
    height?: number,
  ) => void;
  onWordPress?: (
    word: string,
    sentence: string,
    sentenceIndex: number,
  ) => void;
  onSentencePress?: (
    sentence: string,
    sentenceIndex: number,
    unclearInfo?: unknown,
  ) => void;
}

export const NativeParagraphBlock = React.memo(function NativeParagraphBlock({
  node,
  richSentenceWindow,
  showHighlights = true,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  knownWords,
  unclearSentenceMap,
  getCollocations,
  onSentenceLayout,
  onWordPress,
  onSentencePress,
}: NativeParagraphBlockProps) {
  const chunkIndex = node.paragraphChunkIndex ?? 0;
  const chunkCount = node.paragraphChunkCount ?? 1;

  return (
    <View
      style={{
        paddingHorizontal: 20,
        paddingTop: chunkIndex === 0 ? 6 : 0,
        paddingBottom: chunkIndex === chunkCount - 1 ? 6 : 0,
      }}
    >
      {node.sentences.map((sentence, offset) => {
        const sentenceIndex = node.sentenceStartIndex + offset;
        const isRichSentence =
          !richSentenceWindow ||
          richSentenceWindow.centerIndex === null ||
          (sentenceIndex >=
            richSentenceWindow.centerIndex - richSentenceWindow.before &&
            sentenceIndex <=
              richSentenceWindow.centerIndex + richSentenceWindow.after);

        const unclearInfo = unclearSentenceMap?.[sentenceIndex];
        const sentenceCollocations = isRichSentence
          ? getCollocations?.(sentence) || emptyCollocations
          : emptyCollocations;

        return (
          <NativeSentence
            key={`${node.nodeId}:${sentenceIndex}`}
            text={sentence}
            sentenceIndex={sentenceIndex}
            rich={isRichSentence}
            showHighlights={showHighlights}
            highlightSet={highlightSet}
            studyWordSet={studyWordSet}
            studyPhraseSet={studyPhraseSet}
            knownWords={knownWords}
            collocations={sentenceCollocations}
            onSentenceLayout={onSentenceLayout}
            onWordPress={onWordPress}
            onSentencePress={
              unclearInfo
                ? (text, index) => onSentencePress?.(text, index, unclearInfo)
                : undefined
            }
          />
        );
      })}
    </View>
  );
});

export type { NativeParagraphBlockProps };
