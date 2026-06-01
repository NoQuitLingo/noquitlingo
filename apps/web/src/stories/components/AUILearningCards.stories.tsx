import type { Meta, StoryObj } from "@storybook/react-vite";

import ContextCard from "../../components/aui/ContextCard";
import ContextList from "../../components/aui/ContextList";
import DiffCard from "../../components/aui/DiffCard";
import FlashCardStack from "../../components/aui/FlashCardStack";
import SenseCard from "../../components/aui/SenseCard";
import TenseTimeline from "../../components/aui/TenseTimeline";
import VocabGrid from "../../components/aui/VocabGrid";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Components/Web/AUI Learning Cards",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const contexts = [
  {
    id: 1,
    word: "attentive",
    text_content: "The class was quiet and attentive while the guest described the experiment.",
    translation: "嘉宾讲述实验时，全班安静而专注。",
    source: "Collins - adjective",
    status: "learning" as const,
    grammar_pattern: "be + adjective",
    sense_index: 1,
    definition: "listening or watching carefully and with interest",
    definition_cn: "专心的；留意的",
    synonyms: ["focused", "alert"],
  },
  {
    id: 2,
    word: "attentive",
    text_content: "A good tutor is attentive to small pronunciation changes.",
    translation: "好老师会留意细微的发音变化。",
    source: "LDOCE - adjective",
    status: "mastered" as const,
    sense_index: 1,
    definition: "listening or watching carefully and with interest",
    definition_cn: "专心的；留意的",
    synonyms: ["focused", "alert"],
  },
  {
    id: 3,
    word: "attentive",
    text_content: "The waiter was attentive without interrupting the conversation.",
    source: "Example Bank",
    status: "unseen" as const,
  },
];

const vocab = [
  { word: "attentive", definition: "carefully listening or watching" },
  { word: "threshold", definition: "the level at which something begins" },
  { word: "infer", definition: "to guess from evidence" },
  { word: "context", definition: "surrounding situation or words" },
];

export const ContextCardsAndGroups: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StoryGrid>
        <ContextCard
          id="single"
          word="attentive"
          text_content="Learners become more attentive when examples come from material they chose themselves."
          translation="当例句来自学习者自己选择的材料时，他们会更专注。"
          source="Story fixture"
          status="learning"
          grammar_pattern="become + adjective"
          onStatusChange={noop}
          onAction={noop}
          onViewDictionary={noop}
        />
        <div className="rounded-2xl border border-border bg-surface-card p-4">
          <ContextList
            word="attentive"
            contexts={contexts}
            progress={{ total: 3, mastered: 1, learning: 1, unseen: 1 }}
            onStatusChange={noop}
            onAction={noop}
          />
        </div>
        <SenseCard
          senseIndex={2}
          definition="showing care for someone's needs"
          definitionCn="体贴的；关心的"
          partOfSpeech="adjective"
          synonyms={["considerate", "thoughtful"]}
        >
          <p className="p-3 text-sm text-text-secondary">
            Children need attentive adults who notice when practice becomes frustrating.
          </p>
        </SenseCard>
      </StoryGrid>
    </div>
  ),
};

export const VocabularyAndGrammarCards: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="AUI practice cards"
        description="Pure AUI components used by generated learning interfaces."
      >
        <StoryGrid>
          <VocabGrid words={vocab} show_translation challenge_mode />
          <FlashCardStack words={vocab} current_index={1} is_flipped />
          <DiffCard
            original="I have went there yesterday."
            corrected="I went there yesterday."
            label="Tense correction"
          />
        </StoryGrid>
        <div className="mt-6 overflow-x-auto rounded-2xl border border-border bg-surface-raised p-4">
          <TenseTimeline tense="Present Perfect" complexity="high" />
        </div>
      </StorySection>
    </div>
  ),
};
