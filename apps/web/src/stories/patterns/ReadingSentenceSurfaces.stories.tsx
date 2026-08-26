import type { Meta, StoryObj } from "@storybook/react-vite";

import { SentenceBlock } from "../../components/content/shared/SentenceBlock";
import type { Collocation } from "../../components/content/types";
import ExplanationCard from "../../components/sentence-study/views/ExplanationCard";
import { ReadingContentReviewSidebar } from "../../components/reading/ReadingContentReviewSidebar";
import { ReadingLookupPanel } from "../../components/reading/ReadingLookupPanel";
import type { ReadingLookupItem } from "../../components/reading/markerMode";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Reading Sentence Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const collocations: Collocation[] = [
  {
    text: "came up with",
    key_word: "come",
    start_word_idx: 2,
    end_word_idx: 4,
    difficulty: 2,
    confidence: 0.91,
    reasoning: "A common verb particle collocation for inventing or proposing.",
  },
  {
    text: "reduce noise",
    key_word: "reduce",
    start_word_idx: 9,
    end_word_idx: 10,
    difficulty: 1,
    confidence: 0.82,
  },
];

const lookupItems: ReadingLookupItem[] = [
  {
    key: "came up with::4",
    text: "came up with",
    sentence:
      "The researchers came up with a practical way to reduce noise in crowded rooms.",
    sentenceIndex: 4,
    sourceId: "chapter-2",
    createdAt: "2026-05-31T10:00:00Z",
    count: 2,
  },
  {
    key: "threshold::7",
    text: "threshold",
    sentence:
      "Once the signal crossed the threshold, the listener noticed the change immediately.",
    sentenceIndex: 7,
    sourceId: "chapter-2",
    createdAt: "2026-05-31T10:02:00Z",
    count: 1,
  },
];

export const SentenceHighlightMatrix: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6 text-text-primary">
      <StorySection
        title="SentenceBlock Highlight Matrix"
        description="Real SentenceBlock rendering for wordlist highlights, study words, phrases, collocations, known words, unclear sentence flags, and stronger article-review emphasis."
      >
        <div className="space-y-5 rounded-2xl border border-border bg-surface-raised p-5 font-serif text-lg leading-9">
          <SentenceBlock
            text="The researchers came up with a practical way to reduce noise in crowded rooms."
            highlightSet={new Set(["researchers", "practical", "reduce"])}
            studyWordSet={new Set(["noise"])}
            studyPhraseSet={new Set(["came up with"])}
            knownWords={new Set(["the", "with", "a", "to"])}
            showHighlights
            collocations={collocations}
          />
          <SentenceBlock
            text="Because the instruction was dense, she marked the sentence as unclear and asked for a grammar breakdown."
            studyWordSet={new Set(["dense"])}
            showHighlights
            unclearInfo={{ sentence_index: 1, unclear_choice: "grammar" }}
          />
          <SentenceBlock
            text="After the second pass, the phrase began to feel natural rather than memorized."
            highlightSet={new Set(["natural", "memorized"])}
            studyPhraseSet={new Set(["second pass"])}
            showHighlights
            unclearInfo={{ sentence_index: 2, unclear_choice: "both" }}
          />
          <div
            aria-label="Article review highlight emphasis"
            className="review-study-highlights rounded-xl border border-border-subtle bg-surface-canvas p-4"
          >
            <p className="mb-2 font-sans text-xs font-bold uppercase tracking-wider text-text-muted">
              Article review emphasis — targets are darker
            </p>
            <SentenceBlock
              text="The researchers came up with a practical way to reduce noise in crowded rooms."
              highlightSet={new Set(["practical", "reduce"])}
              studyWordSet={new Set(["researchers", "noise"])}
              studyPhraseSet={new Set(["came up with", "crowded rooms"])}
              emphasizedStudyWordSet={new Set(["noise"])}
              emphasizedStudyPhraseSet={new Set(["came up with"])}
              knownWords={new Set(["the", "with", "a", "to"])}
              showHighlights
              collocations={collocations}
            />
          </div>
        </div>
      </StorySection>
    </div>
  ),
};

export const ExplanationStages: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StoryGrid>
        <ExplanationCard
          simplifiedText="**came up with** means to think of or produce an idea. Here it describes researchers finding a practical solution."
          simplifyStage={1}
          isSimplifying={false}
          onSimplifiedResponse={noop}
        />
        <ExplanationCard
          simplifiedText="The sentence has a cause-result structure: **people needed less noise**, so researchers proposed a method."
          simplifyStage={2}
          isSimplifying={false}
          onSimplifiedResponse={noop}
        />
        <ExplanationCard
          simplifiedText="加载失败，请重试"
          simplifyStage={4}
          isSimplifying={false}
          onRetry={noop}
          onSimplifiedResponse={noop}
        />
      </StoryGrid>
      <ExplanationCard
        simplifiedText=""
        simplifyStage={3}
        isSimplifying
        onSimplifiedResponse={noop}
      />
    </div>
  ),
};

export const ReadingLookupAndReviewPanels: Story = {
  render: () => (
    <div className="relative min-h-[720px] overflow-hidden rounded-3xl bg-surface-canvas p-6">
      <StorySection
        title="Reading Floating Panels"
        description="Desktop lookup rail, mobile sheet trigger, and content review sidebar states."
      >
        <p className="max-w-2xl text-sm leading-6 text-text-secondary">
          These components are fixed-position in the reading route, so this
          story uses a tall frame to verify layering and compact controls.
        </p>
      </StorySection>
      <ReadingLookupPanel
        isDesktopOpen
        isMobileOpen={false}
        lookupItems={lookupItems}
        orderedLookupItems={lookupItems}
        onCloseDesktop={noop}
        onCloseMobile={noop}
        onJumpToSentence={noop}
        onOpenDesktop={noop}
        onOpenMobile={noop}
        onRemoveLookupItem={noop}
      />
      <ReadingContentReviewSidebar
        isMobileOpen={false}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={42}
        savedLookupCount={2}
        title="Chapter 2 Review"
        targets={[
          {
            key: '[0,"word","researchers"]',
            queryType: "word",
            text: "researchers",
            sentenceIndex: 0,
            sentenceText:
              "The researchers came up with a practical way to reduce noise in crowded rooms.",
            wasLookedUpAgain: true,
          },
          {
            key: '[1,"phrase","came up with"]',
            queryType: "phrase",
            text: "came up with",
            sentenceIndex: 1,
            sentenceText:
              "The researchers came up with a practical way to reduce noise in crowded rooms.",
            wasLookedUpAgain: false,
          },
        ]}
        onComplete={noop}
        onJumpToSentence={noop}
        onMobileOpenChange={noop}
      />
    </div>
  ),
};
