import React from "react";
import { View } from "react-native";
import type { Collocation, CollocationStore } from "@lumoralingo/shared";
import {
  NativeSentence,
  type NativeSentenceRenderMode,
} from "./NativeSentence";
import type { NativeParagraphNode } from "./types";

const emptyCollocations: Collocation[] = [];

interface NativeParagraphBlockProps {
  node: NativeParagraphNode;
  richSentenceWindow?: {
    centerIndex: number | null;
    before: number;
    after: number;
  } | null;
  interactiveSentenceWindow?: {
    centerIndex: number | null;
    before: number;
    after: number;
  } | null;
  interactiveSentenceIndex?: number | null;
  showHighlights?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, unknown>;
  collocationStore?: CollocationStore;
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
  interactiveSentenceWindow,
  interactiveSentenceIndex,
  showHighlights = true,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  knownWords,
  unclearSentenceMap,
  collocationStore,
  getCollocations,
  onSentenceLayout,
  onWordPress,
  onSentencePress,
}: NativeParagraphBlockProps) {
  const chunkIndex = node.paragraphChunkIndex ?? 0;
  const chunkCount = node.paragraphChunkCount ?? 1;
  const hasInteractiveBoundary =
    (typeof interactiveSentenceWindow?.centerIndex === "number" &&
      Number.isFinite(interactiveSentenceWindow.centerIndex)) ||
    (typeof interactiveSentenceIndex === "number" &&
      Number.isFinite(interactiveSentenceIndex));
  const interactiveStart =
    typeof interactiveSentenceWindow?.centerIndex === "number"
      ? interactiveSentenceWindow.centerIndex - interactiveSentenceWindow.before
      : interactiveSentenceIndex;
  const interactiveEnd =
    typeof interactiveSentenceWindow?.centerIndex === "number"
      ? interactiveSentenceWindow.centerIndex + interactiveSentenceWindow.after
      : interactiveSentenceIndex;
  const isInteractiveParagraph =
    !hasInteractiveBoundary ||
    (typeof interactiveStart === "number" &&
      typeof interactiveEnd === "number" &&
      node.sentenceEndIndex >= interactiveStart &&
      node.sentenceStartIndex <= interactiveEnd);
  const isSentenceRich = React.useCallback(
    (sentenceIndex: number) =>
      !richSentenceWindow ||
      richSentenceWindow.centerIndex === null ||
      (sentenceIndex >= richSentenceWindow.centerIndex - richSentenceWindow.before &&
        sentenceIndex <= richSentenceWindow.centerIndex + richSentenceWindow.after),
    [richSentenceWindow],
  );
  const richSentences = React.useMemo(
    () =>
      node.sentences.filter((_, offset) =>
        isSentenceRich(node.sentenceStartIndex + offset),
      ),
    [isSentenceRich, node.sentenceStartIndex, node.sentences],
  );
  const subscribeCollocations = React.useCallback(
    (listener: () => void) =>
      collocationStore?.subscribeSentences(richSentences, listener) || (() => {}),
    [collocationStore, richSentences],
  );
  const getCollocationSnapshot = React.useCallback(
    () => collocationStore?.getSentencesSnapshot(richSentences) || "",
    [collocationStore, richSentences],
  );
  React.useSyncExternalStore(
    subscribeCollocations,
    getCollocationSnapshot,
    getCollocationSnapshot,
  );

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
        const isRichSentence = isSentenceRich(sentenceIndex);

        const unclearInfo = unclearSentenceMap?.[sentenceIndex];
        const sentenceCollocations = isRichSentence
          ? collocationStore?.getCollocations(sentence) ||
            getCollocations?.(sentence) ||
            emptyCollocations
          : emptyCollocations;
        const renderMode: NativeSentenceRenderMode = !isRichSentence
          ? "plain"
          : isInteractiveParagraph
            ? "interactive"
            : "visualRich";

        return (
          <NativeSentence
            key={`${node.nodeId}:${sentenceIndex}`}
            text={sentence}
            sentenceIndex={sentenceIndex}
            rich={isRichSentence}
            renderMode={renderMode}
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
