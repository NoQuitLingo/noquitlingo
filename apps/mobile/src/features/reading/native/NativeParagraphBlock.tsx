import React from "react";
import {
  Platform,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import {
  ReadingWordWiseContext,
  type Collocation,
  type CollocationStore,
} from "@noquitlingo/shared";
import {
  NATIVE_PARAGRAPH_GAP,
  NativeSentence,
  nativeReadingTokenRowStyle,
  type NativeInteractiveLookupScope,
  type NativeReviewTargetGeometry,
} from "./NativeSentence";
import type {
  NativeParagraphNode,
  NativeReadingBenchmarkEvent,
  NativeSentenceTokenVariant,
  ReadingTouchState,
} from "./types";
import { ReserveStackedHints, useProseFontScale } from "./proseLayout";
import { NativeMathImageCompanion } from "./NativeMathImageCompanion";
import {
  createNativeWordWiseFlow,
  NATIVE_FLOW_HINT_LINE_HEIGHT,
  NativeFlowWordWiseLayer,
} from "./NativeWordWiseTips";
import { getNativeSourceRowStyle } from "./sourceTextLayout";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  getNormalizedKnownLookupWords,
  normalizeNativeLookupText as normalizeLookupText,
} from "./lookupNormalization";

const emptyCollocations: Collocation[] = [];
const paragraphPadding = 6;
const paragraphInset = 20;

const styles = createThemedStyles(({ colors }) => ({
  container: {
    paddingHorizontal: paragraphInset,
  },
  quote: {
    borderStartColor: colors.border.default,
    borderStartWidth: 2,
    marginHorizontal: 20,
    paddingHorizontal: 0,
    paddingStart: 12,
  },
  chunkStart: {
    paddingTop: paragraphPadding,
  },
  chunkEnd: {
    paddingBottom: paragraphPadding,
  },
  flowEnd: {
    paddingBottom: paragraphPadding + NATIVE_PARAGRAPH_GAP,
  },
  listChunkStart: {
    paddingTop: 1,
  },
  listChunkEnd: {
    paddingBottom: 1,
  },
  listLevel0: { paddingStart: 20 },
  listLevel1: { paddingStart: 36 },
  listLevel2: { paddingStart: 52 },
  listLevel3: { paddingStart: 68 },
  listLevel4: { paddingStart: 84 },
  listRow: {
    alignItems: "flex-start",
    direction: "ltr",
    flexDirection: "row",
  },
  listMarker: {
    color: colors.text.secondary,
    fontFamily: "Merriweather",
    fontSize: 18,
    lineHeight: 34,
    textAlign: "center",
    width: 24,
  },
  listContent: {
    flex: 1,
    minWidth: 0,
  },
}));

interface NativeParagraphBlockProps {
  reviewGeometry?: NativeReviewTargetGeometry;
  node: NativeParagraphNode;
  selectedHelpSentenceIndex?: number | null;
  onReviewSelect?: (sentence: string, index: number, reveal?: boolean) => void;
  mathImageUrl?: string;
  itemIndex?: number;
  showHighlights?: boolean;
  interactiveLookupScope?: NativeInteractiveLookupScope;
  emphasizedStudyWordSet?: Set<string>;
  emphasizedStudyPhraseSet?: Set<string>;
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

export const NativeParagraphBlock = React.memo(function NativeParagraphBlock({
  node,
  mathImageUrl,
  itemIndex,
  showHighlights = true,
  interactiveLookupScope = "all",
  emphasizedStudyWordSet,
  emphasizedStudyPhraseSet,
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
  selectedHelpSentenceIndex,
  onReviewSelect,
  reviewGeometry,
}: NativeParagraphBlockProps) {
  const themedStyles = useThemedStyles(styles);
  const fontScale = useProseFontScale();
  const hasWordWise = React.useContext(ReadingWordWiseContext) !== null;
  const reserveStacked = React.useContext(ReserveStackedHints);
  const listLevelStyles = [
    themedStyles.listLevel0,
    themedStyles.listLevel1,
    themedStyles.listLevel2,
    themedStyles.listLevel3,
    themedStyles.listLevel4,
  ];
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
  }, [
    isScrolling,
    itemIndex,
    lightweight,
    node.sentenceEndIndex,
    node.sentenceStartIndex,
    node.sentences.length,
    onBenchmarkEvent,
  ]);
  const normalizedKnownWords = React.useMemo(
    () => getNormalizedKnownLookupWords(knownWords),
    [knownWords],
  );
  const resolveLookupText = React.useCallback(
    ({
      fallbackLookupText,
      lookupVariant,
      sentence,
      wordIndex,
    }: {
      fallbackLookupText: string;
      lookupVariant: NativeSentenceTokenVariant;
      sentence: string;
      wordIndex?: number;
    }) => {
      const canResolveLateCollocation =
        lookupVariant === "word" || lookupVariant === "vocab";
      if (
        !canResolveLateCollocation ||
        typeof wordIndex !== "number" ||
        !Number.isFinite(wordIndex)
      ) {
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
      const normalizedCollocation = normalizeLookupText(
        collocation?.text || "",
      );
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

  // Off-viewport lightweight cells and sentence-level help keep their
  // existing presentation. Grouping the virtual cell itself never changes.
  const flowSeparators =
    !lightweight &&
    !onReviewSelect &&
    selectedHelpSentenceIndex == null &&
    interactiveLookupScope === "all" &&
    node.flowSeparators &&
    !node.sentences.some(
      (_, offset) => unclearSentenceMap?.[node.sentenceStartIndex + offset],
    )
      ? node.flowSeparators
      : undefined;
  const useFlowHints = Boolean(flowSeparators && hasWordWise);
  const wordWiseFlow = React.useMemo(
    () => (useFlowHints ? createNativeWordWiseFlow(paragraphInset) : undefined),
    [useFlowHints, node.nodeId],
  );
  // Reserve a single-line caption gutter before any hint is requested, so
  // a tap or asynchronous gloss cannot move text or invalidate its anchor.
  // A long, stacked iOS paragraph also needs its lane before the first
  // annotation arrives. Keep the stacked row's own metrics and expansion.
  const reservedHintGap = wordWiseFlow
    ? Math.ceil(NATIVE_FLOW_HINT_LINE_HEIGHT * fontScale) + 2
    : reserveStacked &&
        hasWordWise &&
        !lightweight &&
        !onReviewSelect &&
        !node.listKind &&
        interactiveLookupScope === "all"
      ? Math.ceil(16 * fontScale) + 3
      : undefined;
  const flowRowRef = React.useRef<View>(null);
  const setFlowRow = React.useCallback(
    (row: View | null) => {
      flowRowRef.current = row;
      if (wordWiseFlow) wordWiseFlow.geometry.row = row;
    },
    [wordWiseFlow],
  );
  const onFlowLayout = React.useCallback(
    (event: LayoutChangeEvent) => {
      if (!wordWiseFlow) return;
      const geometry = wordWiseFlow.geometry;
      geometry.rowWidth = event.nativeEvent.layout.width;
      geometry.changed();
    },
    [wordWiseFlow],
  );

  const sentenceContent = node.sentences.map((sentence, offset) => {
    const sentenceIndex = node.sentenceStartIndex + offset;
    // Only the exact target sentence receives the active emphasis. Other
    // sentences retain their normal study marks and memoized token trees.
    const emphasize =
      !onReviewSelect || reviewGeometry?.sentenceIndex === sentenceIndex;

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
        reviewSelected={selectedHelpSentenceIndex === sentenceIndex}
        reviewGeometry={
          reviewGeometry?.sentenceIndex === sentenceIndex
            ? reviewGeometry
            : undefined
        }
        onReviewSelect={onReviewSelect}
        compactSpacing={Boolean(node.listKind)}
        flowSeparator={flowSeparators?.[offset]}
        flowRowRef={flowSeparators ? flowRowRef : undefined}
        wordWiseFlow={wordWiseFlow}
        reservedHintGap={reservedHintGap}
        tokenScale={
          Platform.OS === "ios" && reservedHintGap != null
            ? fontScale
            : undefined
        }
        paragraphContinues={
          !onReviewSelect &&
          !node.listKind &&
          (offset < node.sentences.length - 1 || chunkIndex < chunkCount - 1)
        }
        firstLineIndentEm={offset === 0 ? node.firstLineIndentEm : undefined}
        textAlign={node.textAlign}
        showHighlights={decorationsFrozen ? false : showHighlights}
        interactiveLookupScope={interactiveLookupScope}
        emphasizedStudyWordSet={emphasize ? emphasizedStudyWordSet : undefined}
        emphasizedStudyPhraseSet={
          emphasize ? emphasizedStudyPhraseSet : undefined
        }
        lightweight={
          reviewGeometry?.sentenceIndex === sentenceIndex ? false : lightweight
        }
        highlightSet={highlightSet}
        studyWordSet={decorationsFrozen ? undefined : studyWordSet}
        studyPhraseSet={decorationsFrozen ? undefined : studyPhraseSet}
        wordbookPhraseSet={decorationsFrozen ? undefined : wordbookPhraseSet}
        knownWords={knownWords}
        collocations={sentenceCollocations}
        inlineSpans={node.sentenceInlineSpans?.[offset]}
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
  });

  const listLevel = Math.min(Math.max(node.listLevel || 0, 0), 4);
  const showListMarker = Boolean(node.listKind) && chunkIndex === 0;
  const listMarker =
    node.listKind === "ordered" ? `${node.listIndex ?? 1}.` : "\u2022";

  return (
    <View
      testID={`${node.nodeId}:paragraph`}
      collapsable={flowSeparators ? false : undefined}
      // These short prose cells scroll as a unit. Reuse their drawing on
      // Android without replacing the individual text or lookup targets.
      renderToHardwareTextureAndroid={
        Boolean(flowSeparators) && !node.mathImage
      }
      ref={flowSeparators ? setFlowRow : undefined}
      onLayout={wordWiseFlow ? onFlowLayout : undefined}
      style={[
        themedStyles.container,
        node.semanticRole === "blockquote" ? themedStyles.quote : undefined,
        node.listKind ? listLevelStyles[listLevel] : undefined,
        chunkIndex === 0
          ? node.listKind
            ? themedStyles.listChunkStart
            : themedStyles.chunkStart
          : undefined,
        chunkIndex === chunkCount - 1
          ? node.listKind
            ? themedStyles.listChunkEnd
            : flowSeparators
              ? themedStyles.flowEnd
              : themedStyles.chunkEnd
          : undefined,
        flowSeparators ? nativeReadingTokenRowStyle : undefined,
        flowSeparators ? getNativeSourceRowStyle(node.textAlign) : undefined,
      ]}
    >
      {node.listKind ? (
        <View style={themedStyles.listRow}>
          <Text style={themedStyles.listMarker}>
            {showListMarker ? listMarker : ""}
          </Text>
          <View style={themedStyles.listContent}>{sentenceContent}</View>
        </View>
      ) : (
        sentenceContent
      )}
      {wordWiseFlow ? (
        <NativeFlowWordWiseLayer flow={wordWiseFlow} nodeId={node.nodeId} />
      ) : null}
      {node.mathImage && mathImageUrl ? (
        <NativeMathImageCompanion
          companion={node.mathImage}
          imageUrl={mathImageUrl}
          testID={`${node.nodeId}:math-image`}
        />
      ) : null}
    </View>
  );
});

export type { NativeParagraphBlockProps };
