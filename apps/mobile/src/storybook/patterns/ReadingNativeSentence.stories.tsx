import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Collocation } from "@noquitlingo/shared";

import { NativeSentence } from "../../features/reading/native/NativeSentence";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Patterns/Mobile/Native Reading Sentence",
};

export default meta;

const sentence =
  "Careful listeners pay close attention to weak forms instead of memorizing every word.";
const collocations: Collocation[] = [
  {
    text: "pay close attention",
    key_word: "attention",
    start_word_idx: 2,
    end_word_idx: 4,
    difficulty: 2,
    reasoning: "Common verb phrase for focusing carefully.",
  },
  {
    text: "weak forms",
    key_word: "forms",
    start_word_idx: 6,
    end_word_idx: 7,
    difficulty: 1,
  },
];

const longCjkSentence =
  "当你第一次听到一段语速很快的对话时不要急着逐字翻译而应该先判断说话人的态度语境以及最重要的信息然后再回到不熟悉的表达。";
const mixedCjkSentence =
  "在 shadowing-practice 中，先听完整语境，再标记 stress pattern；不要逐词暂停。";
const highlightedMixedSentence =
  "学习者先观察 context，然后用 shadowing 重复整句话，最后检查 rhythm。";
const latinHighlights = new Set(["context", "shadowing", "rhythm"]);

function NarrowSentenceFixture({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.narrowFrame}>
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">{title}</Text>
        {children}
      </SurfaceCard>
    </View>
  );
}

export const HighlightStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">Plain</Text>
        <NativeSentence text={sentence} sentenceIndex={0} />
      </SurfaceCard>
      <SurfaceCard variant="elevated" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Wordlist + study highlights
        </Text>
        <NativeSentence
          text={sentence}
          sentenceIndex={1}
          showHighlights
          highlightSet={new Set(["careful", "listeners", "memorizing"])}
          studyWordSet={new Set(["attention"])}
          studyPhraseSet={new Set(["weak forms"])}
          knownWords={new Set(["to", "every"])}
          collocations={collocations}
        />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Interactive hit targets
        </Text>
        <NativeSentence
          text={sentence}
          sentenceIndex={2}
          renderMode="interactive"
          showHighlights
          studyPhraseSet={new Set(["pay close attention"])}
          collocations={collocations}
          onWordPress={() => {}}
          onSentencePress={() => {}}
        />
      </SurfaceCard>
    </View>
  ),
};

function DetectedCollocationsFixture() {
  return (
    <NarrowSentenceFixture title="Detected collocations">
      <NativeSentence
        text={sentence}
        sentenceIndex={3}
        showHighlights
        collocations={collocations}
        onWordPress={() => {}}
      />
    </NarrowSentenceFixture>
  );
}

export const DetectedCollocationsLight = {
  parameters: { theme: "light" },
  render: () => <DetectedCollocationsFixture />,
};

export const DetectedCollocationsDark = {
  parameters: { theme: "dark" },
  render: () => <DetectedCollocationsFixture />,
};

export const LongUnspacedCjk = {
  render: () => (
    <NarrowSentenceFixture title="Long unspaced Chinese">
      <NativeSentence text={longCjkSentence} sentenceIndex={3} />
    </NarrowSentenceFixture>
  ),
};

export const MixedCjkLatinBoundaries = {
  render: () => (
    <NarrowSentenceFixture title="Mixed CJK and Latin boundaries">
      <NativeSentence text={mixedCjkSentence} sentenceIndex={4} />
    </NarrowSentenceFixture>
  ),
};

export const MixedCjkLatinHighlights = {
  render: () => (
    <NarrowSentenceFixture title="Eligible Latin highlights">
      <NativeSentence
        text={highlightedMixedSentence}
        sentenceIndex={5}
        renderMode="interactive"
        showHighlights
        highlightSet={latinHighlights}
        onWordPress={() => {}}
      />
    </NarrowSentenceFixture>
  ),
};

const styles = StyleSheet.create({
  narrowFrame: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 320,
  },
});
