import type { SentenceStudyCompletionState } from "@noquitlingo/shared";
import { View } from "react-native";

import { SentenceStudyCompletedView } from "../../features/reading/SentenceStudyCompletedView";

const meta = {
  title: "Patterns/Mobile/Sentence Study Completion",
};

export default meta;

const noop = () => {};

const ready: SentenceStudyCompletionState = {
  status: "ready",
  data: {
    learning_language: "en",
    source_id: "storybook:sentence-study",
    word_clicks: ["context", "retrieve", "retained"],
    phrase_clicks: ["fall back on"],
    unclear_sentences: [
      {
        sentence_index: 3,
        unclear_choice: "partly",
        max_simplify_stage: 1,
      },
      {
        sentence_index: 8,
        unclear_choice: "unclear",
        max_simplify_stage: 2,
      },
    ],
    studied_count: 12,
    clear_count: 10,
    is_complete: true,
  },
};

function frame(completion: SentenceStudyCompletionState) {
  return (
    <View className="h-[640px] overflow-hidden rounded-3xl bg-surface-canvas">
      <SentenceStudyCompletedView
        completion={completion}
        onRetry={noop}
        onFinish={noop}
      />
    </View>
  );
}

export const ReadyLight = {
  render: () => frame(ready),
  parameters: { theme: "light" },
};

export const ReadyDark = {
  render: () => frame(ready),
  parameters: { theme: "dark" },
};

export const LoadingSummary = {
  render: () => frame({ status: "loading", data: null }),
};

export const SummaryUnavailable = {
  render: () => frame({ status: "error", data: null }),
};

export const LoadingSummaryDark = {
  ...LoadingSummary,
  parameters: { theme: "dark" },
};

export const SummaryUnavailableDark = {
  ...SummaryUnavailable,
  parameters: { theme: "dark" },
};
