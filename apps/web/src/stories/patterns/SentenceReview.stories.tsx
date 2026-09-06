import type { Meta, StoryObj } from "@storybook/react-vite";

import { ReviewQueueSurface } from "../../views/ReviewQueueSurface";

const explanations = [
  "**Sentence structure**\n\nThe main clause is **the proposal gained traction**. The opening phrase, *despite initial skepticism*, contrasts the early doubts with what happened later.",
  "**Gain traction** means to start receiving support or making progress.\n\n**Skepticism** is a feeling of doubt. Here, people were unsure at first, but gradually supported the proposal.",
  "**A simpler version**\n\nPeople doubted the idea at first. Later, more people supported it. The idea began to make progress.",
  "**用中文理解**\n\n尽管最初有人持怀疑态度，这项提议还是逐渐获得了支持。\n\n**gained traction** 在这里不是指物理上的摩擦力，而是「开始得到支持、取得进展」。注意前后两部分的转折关系。",
];

const noop = () => {};
const meta = {
  title: "Patterns/Web/Sentence Review",
  component: ReviewQueueSurface,
  parameters: { layout: "fullscreen" },
  args: {
    currentItem: {
      id: 7,
      source_id: "epub:storybook:0",
      source_title: "Ideas in Motion",
      chapter_title: "Chapter 4",
      sentence_text:
        "Despite initial skepticism, the proposal gradually gained traction among the committee members.",
      highlighted_items: ["skepticism", "gained traction"],
      difficulty_type: "vocabulary",
      is_first_review: false,
    },
    currentIndex: 2,
    queueLength: 12,
    showTopNavSlot: false,
    showHelpPanel: true,
    helpStage: 1,
    helpContent: explanations[0],
    onBack: noop,
    onPlayAudio: noop,
    onToggleContext: noop,
    onRefreshQueue: noop,
    onStartRandomReview: noop,
    onWordClick: noop,
    onForgot: noop,
    onAction: noop,
    onNext: noop,
    onHelpResponse: noop,
    onRetryHelp: noop,
    onSkipHelp: noop,
  },
} satisfies Meta<typeof ReviewQueueSurface>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ReadyLight: Story = {
  parameters: { theme: "light" },
  args: { showHelpPanel: false },
};
export const ReadyDark: Story = {
  ...ReadyLight,
  parameters: { theme: "dark" },
};
export const RetryNextBatchLight: Story = {
  ...ReadyLight,
  args: {
    showHelpPanel: false,
    selectedAction: "remembered",
    advanceError: true,
  },
};
export const RetryNextBatchDark: Story = {
  ...RetryNextBatchLight,
  parameters: { theme: "dark" },
};
export const SavingAnswer: Story = {
  args: { showHelpPanel: false, isSubmitting: true },
};
export const LongSentence: Story = {
  args: {
    showHelpPanel: false,
    currentItem: {
      ...meta.args.currentItem,
      sentence_text: Array.from(
        { length: 12 },
        () => meta.args.currentItem.sentence_text,
      ).join(" "),
    },
  },
};
export const EmptyLight: Story = {
  parameters: { theme: "light" },
  args: { queueLength: 0, currentItem: undefined, showHelpPanel: false },
};
export const EmptyDark: Story = {
  ...EmptyLight,
  parameters: { theme: "dark" },
};
export const LoadingQueue: Story = {
  args: { loading: true, showHelpPanel: false },
};

export const Stage1Light: Story = { parameters: { theme: "light" } };
export const Stage2Light: Story = {
  parameters: { theme: "light" },
  args: { helpStage: 2, helpContent: explanations[1] },
};
export const Stage3Light: Story = {
  parameters: { theme: "light" },
  args: { helpStage: 3, helpContent: explanations[2] },
};
export const Stage4Light: Story = {
  parameters: { theme: "light" },
  args: { helpStage: 4, helpContent: explanations[3] },
};
export const Stage1Dark: Story = { parameters: { theme: "dark" } };
export const Stage2Dark: Story = {
  ...Stage2Light,
  parameters: { theme: "dark" },
};
export const Stage3Dark: Story = {
  ...Stage3Light,
  parameters: { theme: "dark" },
};
export const Stage4Dark: Story = {
  ...Stage4Light,
  parameters: { theme: "dark" },
};
export const Loading: Story = {
  args: { isLoadingHelp: true, helpContent: "" },
};
export const Streaming: Story = {
  args: {
    isLoadingHelp: true,
    helpContent:
      "**Sentence structure**\n\nThe main clause is **the proposal gained traction**. The opening phrase",
  },
};
export const Submitting: Story = { args: { isSubmitting: true } };
export const LongExplanation: Story = {
  args: {
    helpStage: 2,
    helpContent: Array.from({ length: 12 }, () => explanations[1]).join("\n\n"),
    showContext: true,
    contextData: {
      previous_sentence:
        "The committee had spent weeks debating the new approach.",
      target_sentence: meta.args.currentItem.sentence_text,
      next_sentence:
        "By the end of the meeting, everyone agreed to give it a chance.",
    },
  },
};
export const ArabicSupport: Story = {
  args: {
    helpStage: 4,
    explanationDirection: "rtl",
    helpContent:
      "**شرح الجملة**\n\nعلى الرغم من الشكوك الأولية، بدأ الاقتراح يحظى تدريجياً بدعم أعضاء اللجنة.",
  },
};
