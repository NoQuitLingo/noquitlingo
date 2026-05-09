import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Collocation, CollocationStore } from "@lumoralingo/shared";
import { buildReadingAssetUrl } from "../readingAssetUrl";
import { LegendList } from "./LegendListAdapter";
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
  collocationVersion?: number;
  collocationStore?: CollocationStore;
  richSentenceWindow?: {
    centerIndex: number | null;
    before: number;
    after: number;
  } | null;
  interactiveSentenceIndex?: number | null;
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

type SentenceJumpAlign = "start" | "center";

export interface NativeReadingRendererHandle {
  jumpToSentence: (
    sentenceIndex: number,
    options?: { animated?: boolean; align?: SentenceJumpAlign },
  ) => void;
}

type PendingJump = {
  sentenceIndex: number;
  animated: boolean;
  align: SentenceJumpAlign;
  remainingLayoutAdjustments: number;
  expiresAt: number;
};

const READING_LIST_DRAW_DISTANCE = 1000;
const INTERACTIVE_SENTENCE_BEFORE = 3;
const INTERACTIVE_SENTENCE_AFTER = 3;
const RECENT_JUMP_LAYOUT_ADJUSTMENTS = 2;
const PENDING_JUMP_EXPIRE_MS = 1200;

const getEstimatedReadingItemSize = (
  _index: number,
  item: NativeReadingNode,
): number => {
  switch (item.kind) {
    case "article-header":
      return 260;
    case "heading":
      return 92;
    case "subtitle":
      return 74;
    case "image":
      return 360;
    case "paragraph":
      return Math.max(104, item.sentences.length * 82 + 12);
    default:
      return 160;
  }
};

export const NativeReadingRenderer = forwardRef<
  NativeReadingRendererHandle,
  NativeReadingRendererProps
>(function NativeReadingRenderer(
  {
    nodes,
    sentenceToNodeIndex,
    collocationVersion = 0,
    collocationStore,
    richSentenceWindow,
    interactiveSentenceIndex,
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
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const lastVisibleSentenceRef = useRef<number | null>(null);
  const interactiveParagraphSentenceIndex = useMemo(() => {
    if (
      typeof interactiveSentenceIndex !== "number" ||
      !Number.isFinite(interactiveSentenceIndex)
    ) {
      return interactiveSentenceIndex ?? null;
    }

    const nodeIndex = sentenceToNodeIndex[interactiveSentenceIndex];
    const node = typeof nodeIndex === "number" ? nodes[nodeIndex] : undefined;
    if (node?.kind === "paragraph") {
      return node.sentenceStartIndex;
    }

    return interactiveSentenceIndex;
  }, [interactiveSentenceIndex, nodes, sentenceToNodeIndex]);
  const legacyCollocationVersion = collocationStore
    ? undefined
    : collocationVersion;
  const legacyGetCollocations = collocationStore ? undefined : getCollocations;
  const interactiveSentenceWindow = useMemo(
    () =>
      typeof interactiveParagraphSentenceIndex === "number"
        ? {
            centerIndex: interactiveParagraphSentenceIndex,
            before: INTERACTIVE_SENTENCE_BEFORE,
            after: INTERACTIVE_SENTENCE_AFTER,
          }
        : null,
    [interactiveParagraphSentenceIndex],
  );
  const listExtraData = useMemo(
    () => ({
      collocationStore,
      legacyCollocationVersion,
      legacyGetCollocations,
      highlightSet,
      interactiveSentenceWindow,
      knownWords,
      richSentenceWindow,
      showHighlights,
      studyPhraseSet,
      studyWordSet,
      unclearSentenceMap,
    }),
    [
      collocationStore,
      highlightSet,
      interactiveSentenceWindow,
      knownWords,
      legacyCollocationVersion,
      legacyGetCollocations,
      richSentenceWindow,
      showHighlights,
      studyPhraseSet,
      studyWordSet,
      unclearSentenceMap,
    ],
  );

  const getItemOffset = useCallback((itemIndex: number, refresh = false) => {
    const cachedOffset = itemOffsetsRef.current.get(itemIndex);
    if (typeof cachedOffset === "number" && !refresh) {
      return cachedOffset;
    }

    const offset = listRef.current?.getState?.()?.positionAtIndex?.(itemIndex);
    if (typeof offset === "number" && Number.isFinite(offset)) {
      itemOffsetsRef.current.set(itemIndex, offset);
      return offset;
    }

    return cachedOffset ?? null;
  }, []);

  const getCurrentItemOffsets = useCallback(
    () => new Map(itemOffsetsRef.current),
    [],
  );

  const reportActiveSentence = useCallback((forcePublish = false) => {
    const viewportHeight = viewportHeightRef.current;
    const contentHeight = contentHeightRef.current;
    const scrollRemaining =
      contentHeight - scrollOffsetRef.current - viewportHeight;
    const isScrolledToBottom =
      viewportHeight > 0 &&
      contentHeight > viewportHeight + 1 &&
      scrollRemaining <= 2;
    const viewportAnchorOffset = isScrolledToBottom
      ? viewportHeight
      : viewportHeight > 0
        ? viewportHeight / 2
        : 0;
    const activeSentenceIndex = getActiveSentenceIndex(
      registryRef.current,
      getCurrentItemOffsets(),
      scrollOffsetRef.current,
      viewportAnchorOffset,
    );

    if (
      activeSentenceIndex !== null &&
      (forcePublish || activeSentenceIndex !== lastVisibleSentenceRef.current)
    ) {
      lastVisibleSentenceRef.current = activeSentenceIndex;
      onVisibleSentenceChange?.(activeSentenceIndex);
      return true;
    }

    return activeSentenceIndex !== null;
  }, [getCurrentItemOffsets, onVisibleSentenceChange]);

  const getSentenceAbsoluteOffset = useCallback(
    (
      sentenceIndex: number,
      options: { align?: SentenceJumpAlign; refreshItemOffset?: boolean } = {},
    ) => {
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (!plan || plan.kind !== "fine") {
        return null;
      }

      const itemOffset = getItemOffset(
        plan.itemIndex,
        options.refreshItemOffset,
      );
      if (itemOffset === null) {
        return null;
      }

      const absoluteOffset = itemOffset + plan.offsetWithinItem;
      const sentenceHeight = Number(plan.height ?? 0);
      const offsetWithinSentence =
        options.align === "center" &&
        Number.isFinite(sentenceHeight) &&
        sentenceHeight > 0
          ? sentenceHeight / 2
          : 0;
      return Math.max(absoluteOffset + offsetWithinSentence, 0);
    },
    [getItemOffset],
  );

  useEffect(() => {
    const registry = createSentenceAnchorRegistry();
    Object.entries(sentenceToNodeIndex).forEach(
      ([sentenceIndex, itemIndex]) => {
        registerSentenceOwner(registry, Number(sentenceIndex), itemIndex);
      },
    );
    registryRef.current = registry;
    itemOffsetsRef.current = new Map();
    pendingJumpRef.current = null;
  }, [sentenceToNodeIndex]);

  const performFineAdjustment = useCallback(
    (
      sentenceIndex: number,
      animated: boolean,
      options: {
        align?: SentenceJumpAlign;
        keepPending?: boolean;
        refreshItemOffset?: boolean;
      } = {},
    ) => {
      const absoluteOffset = getSentenceAbsoluteOffset(sentenceIndex, {
        align: options.align,
        refreshItemOffset: options.refreshItemOffset,
      });
      if (absoluteOffset === null) {
        return false;
      }
      const offset =
        options.align === "center" && viewportHeightRef.current > 0
          ? Math.max(absoluteOffset - viewportHeightRef.current / 2, 0)
          : absoluteOffset;

      listRef.current?.scrollToOffset({
        offset,
        animated,
      });
      if (!options.keepPending) {
        pendingJumpRef.current = null;
      }
      return true;
    },
    [getSentenceAbsoluteOffset],
  );

  const getActivePendingJump = useCallback(() => {
    const pendingJump = pendingJumpRef.current;
    if (!pendingJump) {
      return null;
    }

    if (Date.now() > pendingJump.expiresAt) {
      pendingJumpRef.current = null;
      return null;
    }

    return pendingJump;
  }, []);

  const adjustPendingJump = useCallback(() => {
    const pendingJump = getActivePendingJump();
    if (!pendingJump) {
      return false;
    }

    const remainingLayoutAdjustments = Math.max(
      0,
      pendingJump.remainingLayoutAdjustments - 1,
    );
    const keepPending = remainingLayoutAdjustments > 0;
    const adjusted = performFineAdjustment(
      pendingJump.sentenceIndex,
      pendingJump.animated,
      {
        align: pendingJump.align,
        keepPending,
        refreshItemOffset: true,
      },
    );

    if (adjusted && keepPending) {
      pendingJumpRef.current = {
        ...pendingJump,
        animated: false,
        remainingLayoutAdjustments,
      };
    }

    return adjusted;
  }, [getActivePendingJump, performFineAdjustment]);

  const jumpToSentence = useCallback(
    (
      sentenceIndex: number,
      options?: { animated?: boolean; align?: SentenceJumpAlign },
    ) => {
      const animated = options?.animated ?? true;
      const align = options?.align ?? "start";
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (!plan) {
        return;
      }

      pendingJumpRef.current = {
        sentenceIndex,
        animated: false,
        align,
        remainingLayoutAdjustments: RECENT_JUMP_LAYOUT_ADJUSTMENTS,
        expiresAt: Date.now() + PENDING_JUMP_EXPIRE_MS,
      };

      if (
        performFineAdjustment(sentenceIndex, animated, {
          align,
          keepPending: true,
        })
      ) {
        return;
      }

      listRef.current?.scrollToIndex({
        index: plan.itemIndex,
        animated,
      });

      performFineAdjustment(sentenceIndex, false, { align, keepPending: true });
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
    (sentenceIndex: number, localY: number, height?: number) => {
      registerSentenceLayout(registryRef.current, sentenceIndex, localY, height);
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (plan) {
        if (pendingJumpRef.current?.sentenceIndex !== sentenceIndex) {
          getItemOffset(plan.itemIndex);
        }
      }

      reportActiveSentence();

      const pendingJump = pendingJumpRef.current;
      if (pendingJump?.sentenceIndex === sentenceIndex) {
        adjustPendingJump();
      }
    },
    [adjustPendingJump, getItemOffset, reportActiveSentence],
  );

  const renderItem = useCallback(
    ({ item }: { item: NativeReadingNode; index: number }) => {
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
              richSentenceWindow={richSentenceWindow}
              interactiveSentenceWindow={interactiveSentenceWindow}
              interactiveSentenceIndex={interactiveParagraphSentenceIndex}
              showHighlights={showHighlights}
              highlightSet={highlightSet}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              knownWords={knownWords}
              unclearSentenceMap={unclearSentenceMap}
              collocationStore={collocationStore}
              getCollocations={legacyGetCollocations}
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
              resolveMissingDimensions={false}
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
      collocationStore,
      handleSentenceLayout,
      highlightSet,
      interactiveParagraphSentenceIndex,
      interactiveSentenceWindow,
      legacyGetCollocations,
      knownWords,
      unclearSentenceMap,
      onImagePress,
      onSentencePress,
      onWordPress,
      showHighlights,
      sourceId,
      studyPhraseSet,
      studyWordSet,
      richSentenceWindow,
    ],
  );

  return (
    <LegendList
      ref={listRef}
      data={nodes}
      extraData={listExtraData}
      recycleItems
      maintainVisibleContentPosition
      drawDistance={READING_LIST_DRAW_DISTANCE}
      getEstimatedItemSize={getEstimatedReadingItemSize}
      keyExtractor={(item: NativeReadingNode) => item.nodeId}
      getItemType={(item: NativeReadingNode) => item.kind}
      renderItem={renderItem}
      scrollEventThrottle={16}
      onScroll={(event: {
        nativeEvent: {
          contentOffset: { y: number };
          contentSize?: { height?: number };
          layoutMeasurement?: { height?: number };
        };
      }) => {
        const { contentOffset, contentSize, layoutMeasurement } =
          event.nativeEvent;
        scrollOffsetRef.current = contentOffset.y;
        if (typeof layoutMeasurement?.height === "number") {
          viewportHeightRef.current = layoutMeasurement.height;
        }
        if (typeof contentSize?.height === "number") {
          contentHeightRef.current = contentSize.height;
        }
        reportActiveSentence(true);
      }}
      onContentSizeChange={(_width: number, height: number) => {
        if (typeof height === "number" && Number.isFinite(height)) {
          contentHeightRef.current = height;
        }

        adjustPendingJump();
      }}
      onLayout={(event: {
        nativeEvent: { layout?: { height?: number } };
      }) => {
        const height = event.nativeEvent.layout?.height;
        if (typeof height === "number" && Number.isFinite(height)) {
          viewportHeightRef.current = height;
        }

        adjustPendingJump();
      }}
      onViewableItemsChanged={({ viewableItems }: { viewableItems: any[] }) => {
        viewableItems.forEach((entry) => {
          if (typeof entry?.index === "number") {
            getItemOffset(entry.index, true);
          }
        });

        if (reportActiveSentence()) {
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
      style={styles.list}
      contentContainerStyle={styles.contentContainer}
    />
  );
});

const styles = StyleSheet.create({
  list: {
    backgroundColor: "#f4f5f7",
  },
  contentContainer: {
    backgroundColor: "#f4f5f7",
    paddingBottom: 72,
  },
});
