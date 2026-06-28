import { Text, View } from "react-native";

import { DictionaryResultView } from "../../components/DictionaryResultView";
import { CoverCard, MiniCoverStack, SectionHeader } from "../../components/nav/NavCards";
import { Chip, SurfaceCard } from "../../components/ui";

const meta = {
  title: "Patterns/Mobile/Learning",
};

export default meta;

const dictionaryFixture = {
  word: "attentive",
  sources: [
    {
      sourceId: "ldoce5",
      displayName: "Longman",
      found: true,
      entries: [
        {
          headword: "attentive",
          part_of_speech: "adjective",
          frequency: 3,
          senses: [
            {
              definition: "listening or watching carefully and with interest",
              definition_cn: "专心的；留意的",
              examples: [
                {
                  text: "The class was quiet and attentive.",
                  translation: "全班安静而专注。",
                },
              ],
              synonyms: ["alert", "focused"],
            },
          ],
        },
      ],
    },
    {
      sourceId: "collins",
      displayName: "Collins",
      found: true,
      entries: [
        {
          headword: "attentive",
          part_of_speech: "adjective",
          senses: [
            {
              definition: "If you are attentive, you are paying close attention.",
              examples: [
                {
                  text: "A good listener is attentive without interrupting.",
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

export const SourceCards = {
  render: () => (
    <View className="gap-4">
      <SectionHeader
        title="Continue Learning"
        subtitle="Real nav cards with fixed story data"
        rightLabel="3 sources"
      />
      <View className="flex-row gap-3">
        <View className="flex-1">
          <CoverCard
            title="Patient Listening"
            subtitle="Podcast intensive practice"
            coverGlyph="P"
            toneIndex={0}
            typeLabel="Podcast"
            modeBadge="Intensive"
            progress={42}
            showBorder
          />
        </View>
        <View className="flex-1">
          <CoverCard
            title="Slow Reading"
            subtitle="Chapter study"
            coverGlyph="R"
            toneIndex={2}
            typeLabel="Reading"
            chapterBadge="Ch. 4"
            progress={68}
            showBorder
          />
        </View>
      </View>
      <SurfaceCard variant="elevated" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          MiniCoverStack
        </Text>
        <MiniCoverStack
          sources={[
            { toneIndex: 0, coverGlyph: "A" },
            { toneIndex: 1, coverGlyph: "B" },
            { toneIndex: 2, coverGlyph: "C" },
          ]}
        />
      </SurfaceCard>
    </View>
  ),
};

export const DictionaryPattern = {
  render: () => (
    <SurfaceCard variant="default" className="h-[480px] overflow-hidden p-0">
      <DictionaryResultView
        inspectorData={dictionaryFixture}
        contextExplanation="In this sentence, attentive means focused on the speaker and ready to respond."
        isLoading={false}
      />
    </SurfaceCard>
  ),
};

export const DictionaryLoading = {
  render: () => (
    <SurfaceCard variant="default" className="h-[320px] overflow-hidden p-0">
      <DictionaryResultView inspectorData={null} isLoading />
    </SurfaceCard>
  ),
};

export const DictionaryEmpty = {
  render: () => (
    <SurfaceCard variant="default" className="h-[320px] overflow-hidden p-0">
      <DictionaryResultView inspectorData={null} isLoading={false} />
    </SurfaceCard>
  ),
};

export const EmptyLearningState = {
  render: () => (
    <SurfaceCard variant="softGlass" className="gap-4">
      <Text className="text-text-primary text-2xl font-bold">
        Build your first study path
      </Text>
      <Text className="text-text-secondary text-sm leading-6">
        Pattern stories can use mock copy, but should continue composing real
        product primitives and components.
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Chip label="Reading" variant="primary" />
        <Chip label="Podcast" variant="success" />
        <Chip label="Review" variant="neutral" />
      </View>
    </SurfaceCard>
  ),
};
