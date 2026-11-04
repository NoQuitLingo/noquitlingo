import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import {
  SentenceReviewActions,
  SentenceReviewCard,
  SentenceReviewEmptyState,
} from "../../features/review/components/SentenceReviewParts";
import { SentenceReviewHeader } from "../../features/review/components/SentenceReviewHeader";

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
    <View style={{ flex: 1 }}>
      <SentenceReviewHeader currentIndex={2} queueLength={12} onBack={reset} />
      <SentenceReviewCard
        currentItem={{
          ...reviewItem,
          source_title: "The Art of Clear Thinking",
          chapter_title: "Chapter 4",
        }}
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
  parameters: { theme, layout: "fullscreen" },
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
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <SelectedS05Fixture initialStage={2} loading />,
};
export const S05Context = {
  name: "S05 · Context",
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <SelectedS05Fixture initialStage={2} context />,
};
export const S05Long = {
  name: "S05 · Long explanation",
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <SelectedS05Fixture initialStage={3} long />,
};
export const S05LoadingDark = {
  ...S05Loading,
  name: "S05 · Loading · Dark",
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const S05ContextDark = {
  ...S05Context,
  name: "S05 · Context · Dark",
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const S05LongDark = {
  ...S05Long,
  name: "S05 · Long explanation · Dark",
  parameters: { theme: "dark", layout: "fullscreen" },
};

function ReviewSessionFixture({
  retryAdvance = false,
  saving = false,
  long = false,
}: {
  retryAdvance?: boolean;
  saving?: boolean;
  long?: boolean;
}) {
  const [answer, setAnswer] = useState<"forgot" | "remembered" | "easy" | null>(
    retryAdvance ? "remembered" : null,
  );
  const [cardIndex, setCardIndex] = useState(2);
  const [showContext, setShowContext] = useState(false);
  const [finished, setFinished] = useState(false);
  const [helpStage, setHelpStage] = useState(1);
  const reset = () => {
    setAnswer(retryAdvance ? "remembered" : null);
    setCardIndex(2);
    setFinished(false);
    setShowContext(false);
    setHelpStage(1);
  };
  const advance = () => {
    setAnswer(null);
    setHelpStage(1);
    setShowContext(false);
    if (cardIndex >= 3) setFinished(true);
    else setCardIndex(cardIndex + 1);
  };
  if (finished)
    return (
      <SentenceReviewEmptyState
        onBack={reset}
        onRandomReview={reset}
        onRefresh={reset}
      />
    );
  return (
    <View style={{ flex: 1 }}>
      <SentenceReviewHeader
        currentIndex={cardIndex}
        queueLength={4}
        onBack={reset}
      />
      <SentenceReviewCard
        currentItem={{
          ...reviewItem,
          id: cardIndex,
          source_title: "Ideas in Motion",
          chapter_title: "Chapter 4",
          sentence_text: long
            ? Array.from({ length: 12 }, () => reviewItem.sentence_text).join(
                " ",
              )
            : cardIndex === 2
              ? reviewItem.sentence_text
              : "A second sentence helps put the idea into practice.",
        }}
        showContext={showContext}
        contextData={contextData}
        showHelpPanel={answer === "forgot"}
        helpContent={helpByStage[helpStage - 1]}
        helpStage={helpStage}
        isLoadingHelp={false}
        onWordClick={noop}
        onPlayAudio={noop}
        onToggleContext={() => setShowContext((value) => !value)}
        onRefresh={reset}
      />
      <SentenceReviewActions
        showHelpPanel={answer === "forgot"}
        helpStage={helpStage}
        selectedAction={answer}
        advanceError={retryAdvance}
        isSubmitting={saving}
        onForgot={() => setAnswer("forgot")}
        onRemembered={advance}
        onEasy={advance}
        onNext={() => setFinished(true)}
        onHelpResponse={(remembered) =>
          remembered || helpStage >= 4 ? advance() : setHelpStage(helpStage + 1)
        }
        onSkipHelp={advance}
      />
    </View>
  );
}
export const ReadyLight = {
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <ReviewSessionFixture />,
};
export const ReadyDark = {
  ...ReadyLight,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const RetryNextBatchLight = {
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <ReviewSessionFixture retryAdvance />,
};
export const RetryNextBatchDark = {
  ...RetryNextBatchLight,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const SavingAnswer = {
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <ReviewSessionFixture saving />,
};
export const SavingAnswerDark = {
  ...SavingAnswer,
  parameters: { theme: "dark", layout: "fullscreen" },
};
export const LongSentence = {
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <ReviewSessionFixture long />,
};
export const LongSentenceDark = {
  ...LongSentence,
  parameters: { theme: "dark", layout: "fullscreen" },
};

function PunctuationCardFixture({
  highlighted = false,
}: {
  highlighted?: boolean;
}) {
  return (
    <View style={{ flex: 1 }}>
      <SentenceReviewHeader currentIndex={0} queueLength={1} onBack={noop} />
      <SentenceReviewCard
        currentItem={{
          sentence_text: highlighted
            ? "After the connection returned, the reader checked the (saved result!)."
            : "After the connection returned, the reader checked the saved result.",
          highlighted_items: highlighted ? ["saved result"] : [],
          is_first_review: false,
        }}
        showContext={false}
        showHelpPanel={false}
        helpContent=""
        helpStage={1}
        isLoadingHelp={false}
        onWordClick={noop}
        onPlayAudio={noop}
        onToggleContext={noop}
        onRefresh={noop}
      />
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
    </View>
  );
}
export const PunctuationPlain = {
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <PunctuationCardFixture />,
};
export const PunctuationHighlighted = {
  parameters: { theme: "light", layout: "fullscreen" },
  render: () => <PunctuationCardFixture highlighted />,
};
export const PunctuationHighlightedDark = {
  ...PunctuationHighlighted,
  parameters: { theme: "dark", layout: "fullscreen" },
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
