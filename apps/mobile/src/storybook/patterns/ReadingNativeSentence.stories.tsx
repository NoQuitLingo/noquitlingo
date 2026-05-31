import { Text, View } from "react-native";
import type { Collocation } from "@lumoralingo/shared";

import { NativeSentence } from "../../features/reading/native/NativeSentence";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Patterns/Mobile/Native Reading Sentence",
};

export default meta;

const sentence = "Careful listeners pay close attention to weak forms instead of memorizing every word.";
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
