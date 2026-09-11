import type { Meta, StoryObj } from "@storybook/react-vite";

import DictionaryResults from "../../components/aui/DictionaryResults";
import WordInspector, {
  DictionaryCacheNotice,
} from "../../components/reading/WordInspector";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Dictionary Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const dictionaryEntries = [
  {
    headword: "context",
    homnum: 1,
    part_of_speech: "noun",
    pronunciation: "/ˈkɒntekst/",
    inflections: [{ label: "plural", form: "contexts" }],
    senses: [
      {
        index: 1,
        grammar: "countable",
        definition:
          "The context of an idea or event is the general situation that relates to it and helps it to be understood.",
        definition_cn: "语境；背景；上下文",
        examples: [
          {
            text: "You need to understand the historical context of the speech.",
            translation: "你需要理解这次演讲的历史背景。",
          },
        ],
      },
      {
        index: 2,
        grammar: "uncountable",
        definition:
          "The words around another word that help you understand its meaning.",
        examples: [{ text: "Guess the meaning from context." }],
      },
    ],
    phrasal_verbs: [
      {
        phrase: "in context",
        definition: "considered together with the surrounding situation",
        definition_cn: "放在语境中看",
      },
    ],
    etymology: {
      century: "15th century",
      origin: "Latin contextus",
      meaning: "a joining together",
    },
    verb_table: {
      lemma: "contextualize",
      simple_forms: [
        { tense: "present", form: "contextualize" },
        { tense: "past", form: "contextualized" },
      ],
    },
    thesaurus: {
      topic: "situation",
      entries: [
        { word: "background", definition: "the facts behind a situation" },
        { word: "setting", definition: "the place or conditions of an event" },
      ],
      word_sets: ["situation", "circumstances", "background"],
    },
    collocations: [
      {
        pattern: "historical context",
        part_of_speech: "noun phrase",
        translation: "历史背景",
        examples: [
          {
            text: "The chapter explains the historical context.",
            translation: "本章解释了历史背景。",
          },
        ],
      },
      {
        pattern: "in context",
        translation: "放在语境中",
        examples: [],
      },
    ],
    extra_examples: [
      { text: "The quote sounds strange out of context." },
      { text: "Learners often infer meaning from context clues." },
    ],
  },
];

export const DictionaryResultStates: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StoryGrid>
        <DictionaryResults
          word="context"
          source="LDOCE + Collins"
          entries={dictionaryEntries}
        />
        <DictionaryResults
          word="missingword"
          source="Local dictionary"
          entries={[]}
        />
      </StoryGrid>
    </div>
  ),
};

export const WordInspectorShellStates: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="WordInspector safe shell states"
        description="Loading and AI explanation states avoid live background usage/history fetches while still covering the real inspector chrome."
      >
        <div className="grid min-h-[620px] gap-6 lg:grid-cols-2">
          <div className="relative min-h-[620px] overflow-hidden rounded-3xl border border-border bg-surface-raised">
            <WordInspector
              selectedWord="context"
              inspectorData={null}
              isInspecting
              onClose={noop}
              onPlayAudio={noop}
              onMarkAsKnown={noop}
              currentSentenceContext="The context makes the meaning clearer."
              contextExplanation=""
              isExplaining
            />
          </div>
          <div className="relative min-h-[620px] overflow-hidden rounded-3xl border border-border bg-surface-raised">
            <WordInspector
              selectedWord="come up with"
              inspectorData={null}
              isInspecting={false}
              onClose={noop}
              onPlayAudio={noop}
              onMarkAsKnown={noop}
              currentSentenceContext="The researchers came up with a practical way to reduce noise."
              contextExplanation="**come up with** means to produce an idea, answer, or plan after thinking. In this sentence, it describes researchers proposing a useful method."
              canGenerateImage
              onGenerateImage={noop}
            />
          </div>
        </div>
      </StorySection>
    </div>
  ),
};

export const CacheFailureNotices: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="Dictionary cache notifications"
        description="A saved definition stays visible after refresh failure; an initial cache miss uses separate recovery copy."
      >
        <StoryGrid>
          <div className="rounded-3xl border border-border-default bg-surface-card py-4">
            <DictionaryCacheNotice hasSavedResult onRetry={noop} />
          </div>
          <div className="rounded-3xl border border-border-default bg-surface-card py-4">
            <DictionaryCacheNotice hasSavedResult={false} onRetry={noop} />
          </div>
        </StoryGrid>
      </StorySection>
    </div>
  ),
};
