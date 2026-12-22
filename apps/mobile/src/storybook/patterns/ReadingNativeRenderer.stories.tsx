import { View } from "react-native";
import type { Collocation } from "@noquitlingo/shared";

import { NativeReadingRenderer } from "../../features/reading/native/NativeReadingRenderer";
import type { NativeReadingNode } from "../../features/reading/native/types";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Patterns/Mobile/Native Reading Renderer",
};

export default meta;

const nodes: NativeReadingNode[] = [
  {
    kind: "article-header",
    nodeId: "header",
    blockIndex: 0,
    title: "Listening Under Pressure",
    metaLine: "Storybook fixture · 5 sentences",
  },
  {
    kind: "heading",
    nodeId: "heading-1",
    blockIndex: 1,
    text: "Why Small Sounds Matter",
    level: 2,
  },
  {
    kind: "paragraph",
    nodeId: "p-1",
    blockIndex: 2,
    sentences: [
      "Careful listeners pay close attention to weak forms instead of memorizing every word.",
      "They learn to infer meaning from context when a speaker connects sounds quickly.",
    ],
    sentenceStartIndex: 0,
    sentenceEndIndex: 1,
  },
  {
    kind: "subtitle",
    nodeId: "subtitle-1",
    blockIndex: 3,
    text: "Practice cue",
  },
  {
    kind: "paragraph",
    nodeId: "p-2",
    blockIndex: 4,
    sentences: [
      "Mark the phrase that carries the main idea, then replay the sentence once.",
      "After the second pass, the rhythm often feels easier to follow.",
    ],
    sentenceStartIndex: 2,
    sentenceEndIndex: 3,
  },
];

const sentenceToNodeIndex = { 0: 2, 1: 2, 2: 4, 3: 4 };

const getCollocations = (text: string): Collocation[] => {
  if (text.includes("pay close attention")) {
    return [
      {
        text: "pay close attention",
        key_word: "attention",
        start_word_idx: 2,
        end_word_idx: 4,
        difficulty: 2,
      },
    ];
  }
  if (text.includes("infer meaning")) {
    return [
      {
        text: "infer meaning",
        key_word: "infer",
        start_word_idx: 3,
        end_word_idx: 4,
        difficulty: 1,
      },
    ];
  }
  return [];
};

export const ArticleWithHighlights = {
  render: () => (
    <SurfaceCard variant="default" className="h-[620px] overflow-hidden p-0">
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        showHighlights
        highlightSet={new Set(["careful", "context", "replay"])}
        studyWordSet={new Set(["rhythm"])}
        studyPhraseSet={new Set(["second pass"])}
        knownWords={new Set(["the", "to", "a"])}
        getCollocations={getCollocations}
        onWordPress={() => {}}
        onSentencePress={() => {}}
      />
    </SurfaceCard>
  ),
};

export const ArticleWithoutDecorations = {
  render: () => (
    <View className="h-[620px] overflow-hidden rounded-3xl">
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        showHighlights={false}
      />
    </View>
  ),
};
