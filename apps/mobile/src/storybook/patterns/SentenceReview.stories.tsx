import { useState } from "react";
import { Pressable, Text, View } from "react-native";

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
  sentence_text:
    "The proposal gained traction after the team clarified its practical benefits.",
  highlighted_items: ["gained traction", "clarified"],
  is_first_review: false,
};

const contextData = {
  previous_sentence:
    "At first, several members were skeptical about changing the workflow.",
  target_sentence: reviewItem.sentence_text,
  next_sentence:
    "By the end of the meeting, everyone agreed to test it for two weeks.",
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

// S05 uses the selected production card/actions, with local fixture commands.
const helpByStage = [
  "**gained traction** — started receiving support.\n\n**clarified** — made something easier to understand.",
  "**Gained traction** means the proposal started receiving support.\n\n**Clarified its practical benefits** means the team explained how it would help in real life.",
  "**In simpler English:**\n\nPeople started to like the plan after the team explained why it was useful.\n\nThink of **traction** as moving forward with more support.",
  "**gained traction** 在这里不是字面的“获得摩擦力”，而是指一个想法逐渐获得认可和支持。\n\n团队把实际好处解释清楚之后，这个提案才开始得到支持。**after** 连接前后两个事件，点明变化发生的背景。",
];
function SelectedS05Fixture({
  initialStage,
  context = false,
  loading = false,
  long = false,
}: {
  initialStage: number;
  context?: boolean;
  loading?: boolean;
  long?: boolean;
}) {
  const [stage, setStage] = useState(initialStage);
  const [finished, setFinished] = useState(false);
  const [showContext, setShowContext] = useState(context);
  const [notice, setNotice] = useState("");
  const reset = () => {
    setStage(initialStage);
    setFinished(false);
    setShowContext(context);
    setNotice("");
  };
  if (finished)
    return (
      <View style={{ flex: 1, justifyContent: "center", gap: 16 }}>
        <Text className="text-text-primary">
          Preview complete · no review data changed
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={reset}
          style={{ minHeight: 44 }}
        >
          <Text className="text-text-primary">Reset preview</Text>
        </Pressable>
      </View>
    );
  return (
    <View style={{ flex: 1, marginHorizontal: -16 }}>
      <Text
        className="text-text-muted text-xs"
        style={{ paddingHorizontal: 16 }}
      >
        S05 · Selected production layout
      </Text>
      <SentenceReviewCard
        currentItem={{
          ...reviewItem,
          source_title: "The Art of Clear Thinking",
          chapter_title: "Chapter 4",
        }}
        currentIndex={2}
        queueLength={12}
        showContext={showContext}
        contextData={contextData}
        showHelpPanel
        helpContent={
          loading
            ? ""
            : long
              ? [
                  helpByStage[stage - 1],
                  helpByStage[stage - 1],
                  "End of long explanation.",
                ].join("\n\n")
              : helpByStage[stage - 1]
        }
        helpStage={stage}
        isLoadingHelp={loading}
        onWordClick={() => setNotice("Lookup preview · no service called")}
        onPlayAudio={() => setNotice("Audio preview · no service called")}
        onToggleContext={() => setShowContext((value) => !value)}
        onRefresh={reset}
      />
      <SentenceReviewActions
        showHelpPanel
        helpStage={stage}
        selectedAction="forgot"
        isSubmitting={false}
        onForgot={noop}
        onRemembered={noop}
        onEasy={noop}
        onNext={noop}
        onHelpResponse={(remembered) =>
          remembered || stage >= 4 ? setFinished(true) : setStage(stage + 1)
        }
        onSkipHelp={() => setFinished(true)}
      />
      {notice ? (
        <Text className="text-text-muted text-xs">{notice}</Text>
      ) : null}
    </View>
  );
}
const selectedS05 = (initialStage: number, theme = "light") => ({
  name: `S05 · Applied · Stage ${initialStage}${theme === "dark" ? " · Dark" : ""}`,
  parameters: { theme },
  render: () => <SelectedS05Fixture initialStage={initialStage} />,
});
export const S05Stage1 = selectedS05(1);
export const S05Stage2 = selectedS05(2);
export const S05Stage3 = selectedS05(3);
export const S05Stage4 = selectedS05(4);
export const S05Stage1Dark = selectedS05(1, "dark");
export const S05Stage2Dark = selectedS05(2, "dark");
export const S05Stage3Dark = selectedS05(3, "dark");
export const S05Stage4Dark = selectedS05(4, "dark");
export const S05Loading = {
  name: "S05 · Loading",
  parameters: { theme: "light" },
  render: () => <SelectedS05Fixture initialStage={2} loading />,
};
export const S05Context = {
  name: "S05 · Context",
  parameters: { theme: "light" },
  render: () => <SelectedS05Fixture initialStage={2} context />,
};
export const S05Long = {
  name: "S05 · Long explanation",
  parameters: { theme: "light" },
  render: () => <SelectedS05Fixture initialStage={3} long />,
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
