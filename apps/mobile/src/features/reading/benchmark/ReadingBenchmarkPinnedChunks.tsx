import React, { forwardRef } from "react";
import type { CollocationStore } from "@lumoralingo/shared";

import {
  NativePinnedReadingRenderer,
  type NativePinnedReadingRendererProps,
} from "../native/NativePinnedReadingRenderer";
import type { NativeReadingRendererHandle } from "../native/NativeReadingRenderer";
import type {
  NativeReadingBenchmarkEvent,
  NormalizedArticleNodes,
  ReadingScrollDirection,
} from "../native/types";
import type { ReadingBenchmarkData } from "./readingBenchmarkData";

interface ReadingBenchmarkPinnedChunksProps {
  captureId: string;
  data: ReadingBenchmarkData;
  normalized: NormalizedArticleNodes;
  collocationStore: CollocationStore;
  highlightSet: Set<string>;
  onBenchmarkEvent?: (event: NativeReadingBenchmarkEvent) => void;
  onVisibleSentenceChange?: (sentenceIndex: number) => void;
  onViewableItemRangeChange?: (range: {
    firstIndex: number;
    lastIndex: number;
    direction: ReadingScrollDirection;
  }) => void;
  onScrollActivityChange?: (isScrolling: boolean) => void;
}

export const ReadingBenchmarkPinnedChunks = forwardRef<
  NativeReadingRendererHandle,
  ReadingBenchmarkPinnedChunksProps
>(function ReadingBenchmarkPinnedChunks(
  {
    captureId,
    data,
    normalized,
    collocationStore,
    highlightSet,
    onBenchmarkEvent,
    onVisibleSentenceChange,
    onViewableItemRangeChange,
    onScrollActivityChange,
  },
  ref,
) {
  const props: NativePinnedReadingRendererProps = {
    nodes: normalized.nodes,
    sentenceToNodeIndex: normalized.sentenceToNodeIndex,
    collocationStore,
    sourceId: data.sourceId,
    baseUrl: "",
    showHighlights: true,
    highlightSet,
    studyWordSet: data.renderArticle.studyWordSet,
    studyPhraseSet: data.renderArticle.studyPhraseSet,
    knownWords: data.masteredLookupTexts,
    unclearSentenceMap: data.renderArticle.unclearSentenceMap,
    onBenchmarkEvent,
    onVisibleSentenceChange,
    onViewableItemRangeChange,
    onScrollActivityChange,
    debugLabel: `${captureId} · ${data.corpusVariant}`,
    showChunkMarkers: true,
  };

  return <NativePinnedReadingRenderer ref={ref} {...props} />;
});
