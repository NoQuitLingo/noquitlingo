import React from "react";
import { View } from "react-native";
import type { Collocation } from "@lumoralingo/shared";
import { NativeSentence } from "./NativeSentence";
import type { NativeParagraphNode } from "./types";

interface NativeParagraphBlockProps {
  node: NativeParagraphNode;
  showHighlights?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, unknown>;
  getCollocations?: (sentence: string) => Collocation[];
  onSentenceLayout?: (sentenceIndex: number, localY: number) => void;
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

export function NativeParagraphBlock({
  node,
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
  return (
    <View style={{ paddingHorizontal: 20, paddingVertical: 6 }}>
      {node.sentences.map((sentence, offset) => {
        const sentenceIndex = node.sentenceStartIndex + offset;

        const unclearInfo = unclearSentenceMap?.[sentenceIndex];

        return (
          <NativeSentence
            key={`${node.nodeId}:${sentenceIndex}`}
            text={sentence}
            sentenceIndex={sentenceIndex}
            showHighlights={showHighlights}
            highlightSet={highlightSet}
            studyWordSet={studyWordSet}
            studyPhraseSet={studyPhraseSet}
            knownWords={knownWords}
            collocations={getCollocations?.(sentence) || []}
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
}

export type { NativeParagraphBlockProps };
