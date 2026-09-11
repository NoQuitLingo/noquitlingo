import { useState } from "react";
import { Text, View } from "react-native";

import {
  DictionaryActionFooter,
  DictionaryBodySection,
  DictionaryCacheNotice,
  DictionaryExplanationSection,
  DictionaryModalHeader,
  DictionaryTabBar,
} from "../../components/DictionaryModal";
import { DictionaryGeneratedImage } from "../../components/DictionaryGeneratedImage";
import ImageLightbox from "../../components/ImageLightbox";
import { SentenceInspectorModalContent } from "../../components/SentenceInspectorModal";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Components/Mobile/Dictionary Inspector Modal",
};

export default meta;

const noop = () => {};
const localImageDataUri =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7T7NwAAAABJRU5ErkJggg==";

const ldoceEntries = [
  {
    headword: "infer",
    part_of_speech: "verb",
    pronunciation: "in-fur",
    senses: [
      {
        definition:
          "to form an opinion that something is probably true because of available clues",
        definition_cn: "推断；推论",
        examples: [
          {
            text: "Readers infer the speaker's attitude from the surrounding sentence.",
            translation: "读者从上下文推断说话人的态度。",
          },
        ],
      },
    ],
    collocations: [
      {
        pattern: "infer meaning",
        part_of_speech: "verb phrase",
        examples: [{ text: "Learners infer meaning from context." }],
      },
    ],
  },
];

const dictionaryTabs = [
  { key: "LDOCE", label: "LDOCE", entries: ldoceEntries },
];

const historyItems = [
  {
    id: 1,
    word: "infer",
    source_type: "epub",
    source_id: "storybook-chapter-1",
    source_title: "A Quiet Page With Loud Clues",
    context_sentence:
      "They learn to infer meaning from context when a speaker connects sounds quickly.",
    created_at: "2026-05-31T10:00:00Z",
  },
];

const usageGroups = [
  {
    sourceType: "podcast",
    sourceLabel: "Slow English Lab",
    createdAt: "2026-05-31T10:05:00Z",
    items: [
      {
        id: 2,
        word: "infer",
        source_type: "podcast",
        source_title: "Slow English Lab",
        context_sentence:
          "From the pause, we can infer that the speaker is unsure.",
        created_at: "2026-05-31T10:05:00Z",
      },
      {
        id: 3,
        word: "infer",
        source_type: "podcast",
        source_title: "Slow English Lab",
        context_sentence:
          "Listeners infer the missing word from rhythm and stress.",
        created_at: "2026-05-31T10:06:00Z",
      },
    ],
  },
];

function SentenceInspectorFixture({
  currentStage,
  explanations,
  isLoading = false,
  error = null,
}: {
  currentStage: number;
  explanations: Record<number, string>;
  isLoading?: boolean;
  error?: string | null;
}) {
  const [stage, setStage] = useState(currentStage);
  const [visible, setVisible] = useState(true);

  if (!visible) {
    return (
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Sentence inspector closed
        </Text>
        <Text className="text-text-muted text-sm">
          Reload the story to review the native modal again.
        </Text>
      </SurfaceCard>
    );
  }

  return (
    <SentenceInspectorModalContent
      visible={visible}
      onClose={() => setVisible(false)}
      sentence="They learn to infer meaning from context when a speaker connects sounds quickly."
      unclearType="grammar"
      currentStage={stage}
      onSelectStage={(nextStage) => setStage(nextStage)}
      explanations={explanations}
      isLoading={isLoading}
      error={error}
    />
  );
}

function ImageLightboxFixture() {
  const [visible, setVisible] = useState(true);

  if (!visible) {
    return (
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Lightbox closed
        </Text>
        <Text className="text-text-muted text-sm">
          Reload the story to open the full-screen image again.
        </Text>
      </SurfaceCard>
    );
  }

  return (
    <ImageLightbox
      visible={visible}
      imageUrl={localImageDataUri}
      altText="Full-screen generated visualization"
      caption="Local deterministic fixture image with caption overlay."
      onClose={() => setVisible(false)}
    />
  );
}

export const DictionaryWordInspectorStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="p-0">
        <DictionaryModalHeader
          selectedWord="infer"
          isPlaying={false}
          onClose={noop}
          onPlayAudio={noop}
        />
        <DictionaryExplanationSection
          contextExplanation="In this sentence, **infer** means working out an idea from clues instead of seeing it stated directly."
          isExplaining={false}
          generatedImage={null}
          isGeneratingImage={false}
          imagePrompt="A learner connects small clues to understand a sentence."
          selectedWord="infer"
          explainStyle="simple"
          onExplainStyle={noop}
          onGenerateImage={noop}
          onScrollToTop={noop}
        />
        <DictionaryTabBar
          selectedWord="infer"
          dictionaryTabs={dictionaryTabs}
          effectiveTab="LDOCE"
          usagesCount={2}
          historyCount={1}
          onTabChange={noop}
        />
        <DictionaryBodySection
          hasInspectorData
          inspectorFound
          effectiveTab="LDOCE"
          selectedWord="infer"
          dictionaryTabs={dictionaryTabs}
          history={historyItems as any}
          groupedUsages={usageGroups as any}
          isHistoryLoading={false}
          isUsagesLoading={false}
          isInspecting={false}
        />
        <DictionaryActionFooter
          selectedWord="infer"
          onMarkAsKnown={noop}
          onAddToReview={noop}
        />
      </SurfaceCard>
    </View>
  ),
};

export const DictionaryLoadingEmptyAndErrorStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Explanation loading
        </Text>
        <DictionaryExplanationSection
          contextExplanation={null}
          isExplaining
          generatedImage={null}
          isGeneratingImage={false}
          imagePrompt={null}
          selectedWord="context"
          explainStyle="simple"
          onExplainStyle={noop}
          onGenerateImage={noop}
          onScrollToTop={noop}
        />
      </SurfaceCard>

      <SurfaceCard variant="subtle" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Failed definition
        </Text>
        <DictionaryBodySection
          hasInspectorData={false}
          inspectorFound={false}
          effectiveTab="LDOCE"
          selectedWord="zzfixture"
          dictionaryTabs={[]}
          history={[]}
          groupedUsages={[]}
          isHistoryLoading={false}
          isUsagesLoading={false}
          isInspecting={false}
        />
      </SurfaceCard>

      <SurfaceCard variant="elevated" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Usages empty
        </Text>
        <DictionaryBodySection
          hasInspectorData
          inspectorFound
          effectiveTab="USAGES"
          selectedWord="infer"
          dictionaryTabs={[]}
          history={[]}
          groupedUsages={[]}
          isHistoryLoading={false}
          isUsagesLoading={false}
          isInspecting={false}
        />
      </SurfaceCard>
    </View>
  ),
};

export const DictionaryCacheFailureNotices = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="px-0 pt-4">
        <DictionaryCacheNotice hasSavedResult onRetry={noop} />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="px-0 pt-4">
        <DictionaryCacheNotice hasSavedResult={false} onRetry={noop} />
      </SurfaceCard>
    </View>
  ),
};

export const DictionaryCacheFailureNoticesDark = {
  ...DictionaryCacheFailureNotices,
  parameters: { theme: "dark" },
};

export const DictionaryImageStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Generated image available
        </Text>
        <DictionaryGeneratedImage
          imageUrl={localImageDataUri}
          altText="AI visualization for infer"
        />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="gap-3">
        <Text className="text-text-primary text-base font-bold">
          Image generation loading
        </Text>
        <DictionaryExplanationSection
          contextExplanation="The phrase is easier when you picture a learner connecting evidence."
          isExplaining={false}
          generatedImage={null}
          isGeneratingImage
          imagePrompt="A learner connects clues on a page."
          selectedWord="connect clues"
          explainStyle="simple"
          onExplainStyle={noop}
          onGenerateImage={noop}
          onScrollToTop={noop}
        />
      </SurfaceCard>
    </View>
  ),
};

export const ImageLightboxWithCaption = {
  render: () => <ImageLightboxFixture />,
};

export const SentenceInspectorLoaded = {
  render: () => (
    <SentenceInspectorFixture
      currentStage={2}
      explanations={{
        2: "The sentence has two parts: learners infer meaning, and the context explains where the clues come from.",
      }}
    />
  ),
};

export const SentenceInspectorLoading = {
  render: () => (
    <SentenceInspectorFixture currentStage={1} explanations={{}} isLoading />
  ),
};

export const SentenceInspectorError = {
  render: () => (
    <SentenceInspectorFixture
      currentStage={1}
      explanations={{}}
      error="We couldn't load this help. Try again."
    />
  ),
};
