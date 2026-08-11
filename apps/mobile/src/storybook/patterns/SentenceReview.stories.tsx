import { View } from "react-native";

import {
  SentenceReviewActions,
  SentenceReviewCard,
  SentenceReviewEmptyState,
} from "../../features/review/components/SentenceReviewParts";

const meta = {
  title: "Patterns/Mobile/Sentence Review",
};

export default meta;

const noop = () => {};

const reviewItem = {
  sentence_text: "The proposal gained traction after the team clarified its practical benefits.",
  highlighted_items: ["gained traction", "clarified"],
  is_first_review: false,
};

const contextData = {
  previous_sentence: "At first, several members were skeptical about changing the workflow.",
  target_sentence: reviewItem.sentence_text,
  next_sentence: "By the end of the meeting, everyone agreed to test it for two weeks.",
};

export const HighlightedSentenceCard = {
  render: () => (
    <View className="h-[560px] bg-surface-canvas">
      <SentenceReviewCard
        currentItem={reviewItem}
        currentIndex={2}
        queueLength={12}
        showContext={false}
        contextData={null}
        showHelpPanel={false}
        helpContent=""
        helpStage={1}
        isLoadingHelp={false}
        onWordClick={noop}
        onPlayAudio={noop}
        onToggleContext={noop}
        onRefresh={noop}
      />
    </View>
  ),
};

export const ContextAndHelpPanel = {
  render: () => (
    <View className="h-[680px] bg-surface-canvas">
      <SentenceReviewCard
        currentItem={reviewItem}
        currentIndex={2}
        queueLength={12}
        showContext
        contextData={contextData}
        showHelpPanel
        helpContent="**Clue:** _gained traction_ means the idea started receiving support or attention."
        helpStage={2}
        isLoadingHelp={false}
        onWordClick={noop}
        onPlayAudio={noop}
        onToggleContext={noop}
        onRefresh={noop}
      />
    </View>
  ),
};

export const RatingActionBar = {
  render: () => (
    <View className="gap-4 bg-surface-canvas">
      <SentenceReviewActions
        showHelpPanel={false}
        selectedAction={null}
        isSubmitting={false}
        onForgot={noop}
        onRemembered={noop}
        onEasy={noop}
        onNext={noop}
        onHelpResponse={noop}
        onSkipHelp={noop}
      />
      <SentenceReviewActions
        showHelpPanel
        selectedAction="forgot"
        isSubmitting={false}
        onForgot={noop}
        onRemembered={noop}
        onEasy={noop}
        onNext={noop}
        onHelpResponse={noop}
        onSkipHelp={noop}
      />
    </View>
  ),
};

export const EmptyQueue = {
  render: () => (
    <View className="h-[560px] bg-surface-canvas">
      <SentenceReviewEmptyState
        onBack={noop}
        onRandomReview={noop}
        onRefresh={noop}
      />
    </View>
  ),
};
