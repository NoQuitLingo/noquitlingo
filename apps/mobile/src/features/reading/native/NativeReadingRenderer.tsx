import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { StyleSheet, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import type { Collocation } from "@lumoralingo/shared";
import { buildReadingAssetUrl } from "../readingAssetUrl";
import { NativeImageBlock } from "./NativeImageBlock";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import {
  createSentenceAnchorRegistry,
  getActiveSentenceIndex,
  getSentenceScrollPlan,
  registerSentenceLayout,
  registerSentenceOwner,
} from "./sentenceAnchors";
import type { NativeReadingNode, SentenceAnchorRegistry } from "./types";

interface NativeReadingRendererProps {
  nodes: NativeReadingNode[];
  sentenceToNodeIndex: Record<number, number>;
  initialSentenceIndex?: number | null;
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  showHighlights?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, unknown>;
  getCollocations?: (sentence: string) => Collocation[];
  onWordPress?: (word: string, sentence: string, sentenceIndex: number) => void;
  onSentencePress?: (
    sentence: string,
    sentenceIndex: number,
    unclearInfo?: unknown,
  ) => void;
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
  onVisibleSentenceChange?: (sentenceIndex: number) => void;
}

export interface NativeReadingRendererHandle {
  jumpToSentence: (
    sentenceIndex: number,
    options?: { animated?: boolean },
  ) => void;
}

type PendingJump = {
  sentenceIndex: number;
  animated: boolean;
};

export const NativeReadingRenderer = forwardRef<
  NativeReadingRendererHandle,
  NativeReadingRendererProps
>(function NativeReadingRenderer(
  {
    nodes,
    sentenceToNodeIndex,
    initialSentenceIndex,
    sourceId,
    baseUrl = "",
    accessToken,
    showHighlights = true,
    highlightSet,
    studyWordSet,
    studyPhraseSet,
    knownWords,
    unclearSentenceMap,
    getCollocations,
    onWordPress,
    onSentencePress,
    onImagePress,
    onVisibleSentenceChange,
  },
  ref,
) {
  const listRef = useRef<any>(null);
  const registryRef = useRef<SentenceAnchorRegistry>(
    createSentenceAnchorRegistry(),
  );
  const itemOffsetsRef = useRef<Map<number, number>>(new Map());
  const pendingJumpRef = useRef<PendingJump | null>(null);
  const scrollOffsetRef = useRef(0);
  const lastVisibleSentenceRef = useRef<number | null>(null);
  const initialScrollIndex =
    typeof initialSentenceIndex === "number"
      ? sentenceToNodeIndex[initialSentenceIndex]
      : undefined;

  const getSentenceAbsoluteOffset = useCallback((sentenceIndex: number) => {
    const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
    if (!plan || plan.kind !== "fine") {
      return null;
    }

    const itemOffset = itemOffsetsRef.current.get(plan.itemIndex);
    if (typeof itemOffset !== "number") {
      return null;
    }

    return Math.max(itemOffset + plan.offsetWithinItem, 0);
  }, []);

  useEffect(() => {
    const registry = createSentenceAnchorRegistry();
    Object.entries(sentenceToNodeIndex).forEach(
      ([sentenceIndex, itemIndex]) => {
        registerSentenceOwner(registry, Number(sentenceIndex), itemIndex);
      },
    );
    registryRef.current = registry;
    pendingJumpRef.current = null;
  }, [sentenceToNodeIndex]);

  const performFineAdjustment = useCallback(
    (sentenceIndex: number, animated: boolean) => {
      const absoluteOffset = getSentenceAbsoluteOffset(sentenceIndex);
      if (absoluteOffset === null) {
        return false;
      }

      listRef.current?.scrollToOffset({
        offset: absoluteOffset,
        animated,
      });
      pendingJumpRef.current = null;
      return true;
    },
    [getSentenceAbsoluteOffset],
  );

  const jumpToSentence = useCallback(
    (sentenceIndex: number, options?: { animated?: boolean }) => {
      const animated = options?.animated ?? true;
      if (performFineAdjustment(sentenceIndex, animated)) {
        return;
      }

      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (!plan) {
        return;
      }

      listRef.current?.scrollToIndex({
        index: plan.itemIndex,
        animated,
        viewPosition: 0,
      });

      if (!performFineAdjustment(sentenceIndex, animated)) {
        pendingJumpRef.current = {
          sentenceIndex,
          animated: animated ? false : animated,
        };
      }
    },
    [performFineAdjustment],
  );

  useImperativeHandle(
    ref,
    () => ({
      jumpToSentence,
    }),
    [jumpToSentence],
  );

  const handleSentenceLayout = useCallback(
    (sentenceIndex: number, localY: number) => {
      registerSentenceLayout(registryRef.current, sentenceIndex, localY);

      const activeSentenceIndex = getActiveSentenceIndex(
        registryRef.current,
        itemOffsetsRef.current,
        scrollOffsetRef.current,
        32,
      );
      if (
        activeSentenceIndex !== null &&
        activeSentenceIndex !== lastVisibleSentenceRef.current
      ) {
        lastVisibleSentenceRef.current = activeSentenceIndex;
        onVisibleSentenceChange?.(activeSentenceIndex);
      }

      const pendingJump = pendingJumpRef.current;
      if (pendingJump?.sentenceIndex === sentenceIndex) {
        performFineAdjustment(sentenceIndex, pendingJump.animated);
      }
    },
    [onVisibleSentenceChange, performFineAdjustment],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: NativeReadingNode; index: number }) => {
      if (item.kind === "article-header") {
        return (
          <View
            key={item.nodeId}
            style={{ paddingHorizontal: 24, paddingTop: 40, paddingBottom: 34 }}
          >
            <View
              style={{
                alignItems: "center",
                flexDirection: "row",
                gap: 12,
                marginBottom: 20,
              }}
            >
              <Text
                style={{
                  backgroundColor: "rgba(181, 118, 20, 0.12)",
                  borderColor: "rgba(181, 118, 20, 0.28)",
                  borderRadius: 4,
                  borderWidth: 1,
                  color: "#b57614",
                  fontSize: 10,
                  fontWeight: "700",
                  letterSpacing: 1.2,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  textTransform: "uppercase",
                }}
              >
                Reading Mode
              </Text>
              <View
                style={{
                  backgroundColor: "rgba(181, 118, 20, 0.25)",
                  flex: 1,
                  height: 1,
                }}
              />
            </View>

            <Text
              style={{
                color: "#1b1f24",
                fontFamily: "Merriweather",
                fontSize: 32,
                fontWeight: "700",
                letterSpacing: -0.6,
                lineHeight: 38,
                marginBottom: item.metaLine ? 18 : 0,
              }}
            >
              {item.title}
            </Text>

            {item.metaLine ? (
              <Text
                style={{
                  borderTopColor: "rgba(28, 28, 30, 0.12)",
                  borderTopWidth: 1,
                  color: "#6b7280",
                  fontFamily: "monospace",
                  fontSize: 11,
                  letterSpacing: 0.8,
                  lineHeight: 18,
                  paddingTop: 14,
                  textTransform: "uppercase",
                }}
              >
                {item.metaLine}
              </Text>
            ) : null}
          </View>
        );
      }

      if (item.kind === "paragraph") {
        return (
          <View key={item.nodeId}>
            <NativeParagraphBlock
              node={item}
              showHighlights={showHighlights}
              highlightSet={highlightSet}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              knownWords={knownWords}
              unclearSentenceMap={unclearSentenceMap}
              getCollocations={getCollocations}
              onSentenceLayout={handleSentenceLayout}
              onWordPress={onWordPress}
              onSentencePress={onSentencePress}
            />
          </View>
        );
      }

      if (item.kind === "image") {
        const imageUrl = buildReadingAssetUrl({
          baseUrl,
          sourceId,
          assetPath: item.imagePath,
          accessToken,
        });

        return (
          <View key={item.nodeId}>
            <NativeImageBlock
              node={item}
              imageUrl={imageUrl}
              onPressImage={onImagePress}
            />
          </View>
        );
      }

      return (
        <View
          key={item.nodeId}
          style={{ paddingHorizontal: 20, paddingTop: 18, paddingBottom: 8 }}
        >
          <Text
            style={{
              color: item.kind === "subtitle" ? "#4b5563" : "#1b1f24",
              fontSize: item.kind === "subtitle" ? 18 : 26,
              lineHeight: item.kind === "subtitle" ? 28 : 34,
              fontWeight: item.kind === "subtitle" ? "400" : "700",
              fontStyle: item.kind === "subtitle" ? "italic" : "normal",
            }}
          >
            {item.text}
          </Text>
        </View>
      );
    },
    [
      accessToken,
      baseUrl,
      getCollocations,
      handleSentenceLayout,
      highlightSet,
      knownWords,
      unclearSentenceMap,
      onImagePress,
      onSentencePress,
      onWordPress,
      showHighlights,
      sourceId,
      studyPhraseSet,
      studyWordSet,
    ],
  );

  const CellRendererComponent = useCallback((props: any) => {
    const flattenedStyle = StyleSheet.flatten(props.style) || {};
    const absoluteOffset =
      typeof flattenedStyle.top === "number"
        ? flattenedStyle.top
        : typeof flattenedStyle.left === "number"
          ? flattenedStyle.left
          : undefined;

    if (typeof props.index === "number" && typeof absoluteOffset === "number") {
      itemOffsetsRef.current.set(props.index, absoluteOffset);
    }

    return <View {...props} />;
  }, []);

  return (
    <FlashList
      ref={listRef}
      data={nodes}
      initialScrollIndex={initialScrollIndex}
      CellRendererComponent={CellRendererComponent}
      keyExtractor={(item) => item.nodeId}
      renderItem={renderItem}
      scrollEventThrottle={16}
      onScroll={(event: { nativeEvent: { contentOffset: { y: number } } }) => {
        scrollOffsetRef.current = event.nativeEvent.contentOffset.y;

        const activeSentenceIndex = getActiveSentenceIndex(
          registryRef.current,
          itemOffsetsRef.current,
          scrollOffsetRef.current,
          32,
        );

        if (
          activeSentenceIndex !== null &&
          activeSentenceIndex !== lastVisibleSentenceRef.current
        ) {
          lastVisibleSentenceRef.current = activeSentenceIndex;
          onVisibleSentenceChange?.(activeSentenceIndex);
        }
      }}
      onViewableItemsChanged={({ viewableItems }: { viewableItems: any[] }) => {
        const activeSentenceIndex = getActiveSentenceIndex(
          registryRef.current,
          itemOffsetsRef.current,
          scrollOffsetRef.current,
          32,
        );

        if (activeSentenceIndex !== null) {
          if (activeSentenceIndex !== lastVisibleSentenceRef.current) {
            lastVisibleSentenceRef.current = activeSentenceIndex;
            onVisibleSentenceChange?.(activeSentenceIndex);
          }
          return;
        }

        const firstParagraph = viewableItems.find(
          (entry) => entry?.item?.kind === "paragraph",
        )?.item;

        if (firstParagraph?.kind === "paragraph") {
          if (
            lastVisibleSentenceRef.current !== firstParagraph.sentenceStartIndex
          ) {
            lastVisibleSentenceRef.current = firstParagraph.sentenceStartIndex;
            onVisibleSentenceChange?.(firstParagraph.sentenceStartIndex);
          }
        }
      }}
    />
  );
});
