import React from "react";
import { View } from "react-native";
import type { Collocation, CollocationStore } from "@lumoralingo/shared";
import { NativeSentence } from "./NativeSentence";
import type {
  NativeParagraphNode,
  NativeReadingBenchmarkEvent,
  ReadingTouchState,
} from "./types";

const emptyCollocations: Collocation[] = [];

interface NativeParagraphBlockProps {
  node: NativeParagraphNode;
  itemIndex?: number;
  showHighlights?: boolean;
  lightweight?: boolean;
  isScrolling?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  decorationsFrozen?: boolean;
  unclearSentenceMap?: Record<number, unknown>;
  collocationStore?: CollocationStore;
  subscribeCollocationUpdates?: (
    node: NativeParagraphNode,
    itemIndex: number | undefined,
    sentences: string[],
    listener: () => void,
  ) => () => void;
  getCollocations?: (sentence: string) => Collocation[];
  getScrollTouchState?: () => ReadingTouchState;
  onLookupTouchStart?: () => void;
  onBenchmarkEvent?: (event: NativeReadingBenchmarkEvent) => void;
  onSentenceLayout?: (
    sentenceIndex: number,
    localY: number,
    height?: number,
  ) => void;
  onWordPress?: (
    word: string,
    sentence: string,
    sentenceIndex: number,
    keyWord?: string,
  ) => void;
  onSentencePress?: (
    sentence: string,
    sentenceIndex: number,
    unclearInfo?: unknown,
  ) => void;
}

const normalizeLookupText = (value: string): string =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const NativeParagraphBlock = React.memo(function NativeParagraphBlock({
  node,
  itemIndex,
  showHighlights = true,
  lightweight = false,
  isScrolling = false,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  wordbookPhraseSet,
  knownWords,
  decorationsFrozen = false,
  unclearSentenceMap,
  collocationStore,
  subscribeCollocationUpdates,
  getCollocations,
  getScrollTouchState,
  onLookupTouchStart,
  onBenchmarkEvent,
  onSentenceLayout,
  onWordPress,
  onSentencePress,
}: NativeParagraphBlockProps) {
  const chunkIndex = node.paragraphChunkIndex ?? 0;
  const chunkCount = node.paragraphChunkCount ?? 1;
  const subscribedSentences = React.useMemo(
    () => node.sentences,
    [node.sentences],
  );
  const subscribeCollocations = React.useCallback(
    (listener: () => void) => {
      if (lightweight || decorationsFrozen) {
        return () => {};
      }

      if (subscribeCollocationUpdates) {
        return subscribeCollocationUpdates(
          node,
          itemIndex,
          subscribedSentences,
          listener,
        );
      }
      return (
        collocationStore?.subscribeSentences(subscribedSentences, listener) ||
        (() => {})
      );
    },
    [
      collocationStore,
      decorationsFrozen,
      itemIndex,
      lightweight,
      node,
      subscribedSentences,
      subscribeCollocationUpdates,
    ],
  );
  const getCollocationSnapshot = React.useCallback(
    () =>
      lightweight || decorationsFrozen
        ? ""
        : collocationStore?.getSentencesSnapshot(subscribedSentences) || "",
    [collocationStore, decorationsFrozen, lightweight, subscribedSentences],
  );
  React.useSyncExternalStore(
    subscribeCollocations,
    getCollocationSnapshot,
    getCollocationSnapshot,
  );
  React.useEffect(() => {
    onBenchmarkEvent?.({
      type: "paragraph-mode",
      itemIndex:
        typeof itemIndex === "number" && Number.isFinite(itemIndex)
          ? itemIndex
          : null,
      sentenceStartIndex: node.sentenceStartIndex,
      sentenceEndIndex: node.sentenceEndIndex,
      lightweight,
      sentenceCount: node.sentences.length,
      isScrolling,
    });
  }, [isScrolling, itemIndex, lightweight, node.sentenceEndIndex, node.sentenceStartIndex, node.sentences.length, onBenchmarkEvent]);
  const normalizedKnownWords = React.useMemo(() => {
    const normalized = new Set<string>();
    knownWords?.forEach((entry) => {
      const text = normalizeLookupText(String(entry || ""));
      if (text) normalized.add(text);
    });
    return normalized;
  }, [knownWords]);
  const resolveLookupText = React.useCallback(
    ({
      fallbackLookupText,
      sentence,
      wordIndex,
    }: {
      fallbackLookupText: string;
      sentence: string;
      wordIndex?: number;
    }) => {
      if (typeof wordIndex !== "number" || !Number.isFinite(wordIndex)) {
        return fallbackLookupText;
      }

      const latestCollocations =
        collocationStore?.getCollocations(sentence) ||
        getCollocations?.(sentence) ||
        emptyCollocations;
      const collocation = latestCollocations.find(
        (entry) =>
          wordIndex >= entry.start_word_idx && wordIndex <= entry.end_word_idx,
      );
      const normalizedCollocation = normalizeLookupText(collocation?.text || "");
      if (
        normalizedCollocation &&
        !normalizedKnownWords.has(normalizedCollocation)
      ) {
        return normalizedCollocation;
      }

      return fallbackLookupText;
    },
    [collocationStore, getCollocations, normalizedKnownWords],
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

        const unclearInfo = unclearSentenceMap?.[sentenceIndex];
        const sentenceCollocations =
          lightweight || decorationsFrozen
            ? emptyCollocations
            : collocationStore?.getCollocations(sentence) ||
              getCollocations?.(sentence) ||
              emptyCollocations;

        return (
          <NativeSentence
            key={`${node.nodeId}:${sentenceIndex}`}
            text={sentence}
            sentenceIndex={sentenceIndex}
            showHighlights={decorationsFrozen ? false : showHighlights}
            lightweight={lightweight}
            highlightSet={highlightSet}
            studyWordSet={decorationsFrozen ? undefined : studyWordSet}
            studyPhraseSet={decorationsFrozen ? undefined : studyPhraseSet}
            wordbookPhraseSet={decorationsFrozen ? undefined : wordbookPhraseSet}
            knownWords={knownWords}
            collocations={sentenceCollocations}
            resolveLookupText={resolveLookupText}
            getScrollTouchState={getScrollTouchState}
            onLookupTouchStart={onLookupTouchStart}
            onBenchmarkEvent={onBenchmarkEvent}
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
