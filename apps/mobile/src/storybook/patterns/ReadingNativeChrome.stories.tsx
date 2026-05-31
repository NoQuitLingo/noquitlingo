import { Text, View } from "react-native";
import type { Collocation } from "@lumoralingo/shared";

import { SurfaceCard } from "../../components/ui";
import { MobileReadingToolbar } from "../../features/reading/native/MobileReadingToolbar";
import { NativeImageBlock } from "../../features/reading/native/NativeImageBlock";
import { NativePageReadingRenderer } from "../../features/reading/native/NativePageReadingRenderer";
import { NativePinnedReadingRenderer } from "../../features/reading/native/NativePinnedReadingRenderer";
import type { NativeReadingNode } from "../../features/reading/native/types";

const meta = {
  title: "Patterns/Mobile/Native Reading Chrome",
};

export default meta;

const noop = () => {};
const setCollocationLevel = () => {};

const localImageDataUri =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7T7NwAAAABJRU5ErkJggg==";

const proseNodes: NativeReadingNode[] = [
  {
    kind: "article-header",
    nodeId: "header",
    blockIndex: 0,
    title: "A Quiet Page With Loud Clues",
    metaLine: "Storybook fixture · native pinned renderer",
  },
  {
    kind: "paragraph",
    nodeId: "p-1",
    blockIndex: 1,
    sentences: [
      "Careful readers notice small signals before they open a dictionary.",
      "They connect the phrase to the paragraph and keep reading with confidence.",
    ],
    sentenceStartIndex: 0,
    sentenceEndIndex: 1,
  },
  {
    kind: "heading",
    nodeId: "h-1",
    blockIndex: 2,
    text: "Pinned chunks keep context nearby",
    level: 2,
  },
  {
    kind: "paragraph",
    nodeId: "p-2",
    blockIndex: 3,
    sentences: [
      "The next sentence stays readable while background chunks continue loading.",
      "Vocabulary highlights remain stable during fast scrolling.",
    ],
    sentenceStartIndex: 2,
    sentenceEndIndex: 3,
  },
];

const sentenceToNodeIndex = { 0: 1, 1: 1, 2: 3, 3: 3 };

const collocations: Collocation[] = [
  {
    text: "open a dictionary",
    key_word: "dictionary",
    start_word_idx: 8,
    end_word_idx: 10,
    difficulty: 1,
  },
  {
    text: "keep reading",
    key_word: "reading",
    start_word_idx: 9,
    end_word_idx: 10,
    difficulty: 2,
  },
];

const pageNodes: NativeReadingNode[] = [
  {
    kind: "article-header",
    nodeId: "page-header",
    blockIndex: 0,
    title: "Image Page Reader",
    metaLine: "Storybook fixture · fixed layout",
  },
  {
    kind: "image",
    nodeId: "page-1",
    blockIndex: 1,
    pageIndex: 0,
    imagePath: "storybook/page-one.png",
    imageWidth: 900,
    imageHeight: 1200,
    alt: "A sample illustrated reading page",
    caption: "Page image with known metadata dimensions.",
  },
  {
    kind: "image",
    nodeId: "page-2",
    blockIndex: 2,
    pageIndex: 1,
    imagePath: "storybook/page-two.png",
    alt: "A sample page without image dimensions",
    caption: "Fallback aspect ratio is used when dimensions are missing.",
  },
];

export const ToolbarStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="overflow-hidden p-0">
        <MobileReadingToolbar
          collocationDisplayLevel="core"
          effectiveMarkerModeEnabled
          isContentReviewMode={false}
          readerChromeState={{
            readerMode: "prose",
            showTextLearningControls: true,
            showCollocationControls: true,
            canUseSentenceTracker: true,
          }}
          readingSentenceStudySourceId="epub:fixture:chapter-1"
          showHighlights
          tocItemsCount={8}
          tocNavigableCount={6}
          visibleHighlightCount={14}
          onBack={noop}
          onOpenSentenceStudy={noop}
          onOpenToc={noop}
          onToggleHighlights={noop}
          onToggleMarkerMode={noop}
          onSetCollocationDisplayLevel={setCollocationLevel}
        />
      </SurfaceCard>

      <SurfaceCard variant="subtle" className="overflow-hidden p-0">
        <MobileReadingToolbar
          collocationDisplayLevel="basic"
          effectiveMarkerModeEnabled={false}
          isContentReviewMode
          readerChromeState={{
            readerMode: "page",
            showTextLearningControls: false,
            showCollocationControls: false,
            canUseSentenceTracker: false,
          }}
          readingSentenceStudySourceId={null}
          showHighlights={false}
          tocItemsCount={3}
          tocNavigableCount={3}
          visibleHighlightCount={0}
          onBack={noop}
          onOpenSentenceStudy={noop}
          onOpenToc={noop}
          onToggleHighlights={noop}
          onToggleMarkerMode={noop}
          onSetCollocationDisplayLevel={setCollocationLevel}
        />
      </SurfaceCard>
    </View>
  ),
};

export const ImageBlockStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="p-0">
        <NativeImageBlock
          node={pageNodes[1] as Extract<NativeReadingNode, { kind: "image" }>}
          imageUrl={localImageDataUri}
          onPressImage={noop}
        />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="p-0">
        <NativeImageBlock
          node={pageNodes[2] as Extract<NativeReadingNode, { kind: "image" }>}
          imageUrl={localImageDataUri}
          fallbackAspectRatio={0.72}
          resolveMissingDimensions={false}
          onPressImage={noop}
        />
      </SurfaceCard>
    </View>
  ),
};

export const PinnedRendererWithHighlights = {
  render: () => (
    <SurfaceCard variant="default" className="h-[620px] overflow-hidden p-0">
      <NativePinnedReadingRenderer
        nodes={proseNodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        showHighlights
        highlightSet={new Set(["careful", "signals", "confidence"])}
        studyWordSet={new Set(["dictionary"])}
        studyPhraseSet={new Set(["keep reading"])}
        knownWords={new Set(["they", "the"])}
        getCollocations={() => collocations}
        onWordPress={noop}
        onSentencePress={noop}
        initialChunkCount={1}
        initialAfterChunkCount={1}
      />
    </SurfaceCard>
  ),
};

export const PageRendererStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="h-[620px] overflow-hidden p-0">
        <NativePageReadingRenderer
          nodes={pageNodes}
          sourceId="storybook:page-reader"
          previousSection={{ title: "Previous chapter", sourceId: "prev" }}
          nextSection={{ title: "Next chapter", sourceId: "next" }}
          onImagePress={noop}
          onNavigateToSection={noop}
          onLoadPreviousSection={noop}
          onLoadNextSection={noop}
        />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="h-56 overflow-hidden p-0">
        <Text className="px-4 pt-4 text-text-primary text-base font-bold">
          Empty image pages
        </Text>
        <NativePageReadingRenderer nodes={[]} sourceId="storybook:empty-pages" />
      </SurfaceCard>
    </View>
  ),
};
