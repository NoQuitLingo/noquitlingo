import type { ContextualLookupConversationViewModel } from "@lumoralingo/shared";
import { Check, RotateCcw } from "lucide-react-native";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { DictionaryConversationSection } from "../../components/DictionaryConversationSection";
import { IconButton } from "../../components/ui/IconButton";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Components/Mobile/Dictionary Conversation",
  parameters: { layout: "fullscreen" },
};

export default meta;

type ConversationState =
  | "completed"
  | "thinking"
  | "streaming"
  | "partial-error"
  | "nonretryable-error"
  | "initial-error";
type ConversationData = ContextualLookupConversationViewModel["data"];

const question = "How is infer different from guess?";
const partialAnswer =
  "To **infer** is to reach a conclusion from evidence. A guess may have little evidence behind it. Here, the speaker's pause ";
const completedAnswer =
  "To **infer** is to reach a conclusion from evidence. A guess may have little evidence behind it. Here, the speaker's pause gives the listener a clue that they are unsure.\n\nFor example: *From her hesitation, I inferred that she needed more time.* The hesitation supports the conclusion, even though she never says it directly.";

function makeData(state: ConversationState): ConversationData {
  const streaming = state === "thinking" || state === "streaming";
  const error: ConversationData["error"] =
    state === "partial-error"
      ? { code: "provider_timeout", retryable: true }
      : state === "nonretryable-error" || state === "initial-error"
        ? { code: "provider_unavailable", retryable: false }
        : null;
  const messages: ConversationData["messages"] =
    state === "initial-error"
      ? []
      : [
          {
            id: "storybook-question-1",
            role: "user",
            content: question,
            status: "complete",
          },
          {
            id: "storybook-answer-1",
            role: "assistant",
            content:
              state === "completed"
                ? completedAnswer
                : state === "streaming" ||
                    state === "partial-error" ||
                    state === "nonretryable-error"
                  ? partialAnswer
                  : "",
            status: streaming ? "streaming" : error ? "error" : "complete",
            ...(error ? { error } : {}),
          },
        ];

  if (state === "completed") {
    messages.push(
      {
        id: "storybook-question-2",
        role: "user",
        content: "Can I use infer when I am not completely certain?",
        status: "complete",
      },
      {
        id: "storybook-answer-2",
        role: "assistant",
        content:
          "Yes. **Infer** describes how you reach a conclusion, not how certain it is. You can say *I inferred that she was tired, but I may have been mistaken.* Use **know** only when you want to express certainty.",
        status: "complete",
      },
    );
  }

  return {
    messages,
    status: streaming ? "streaming" : error ? "error" : "idle",
    error,
    canSubmit: !streaming && (!error || error.retryable),
    remainingTurns:
      10 - messages.filter((message) => message.role === "user").length,
    maxTurns: 10,
  };
}

function DictionaryConversationFixture({
  initialState,
}: {
  initialState: ConversationState;
}) {
  const { colors } = useMobileTheme();
  const [data, setData] = useState(() => makeData(initialState));
  const [sectionKey, setSectionKey] = useState(0);

  const completeAnswer = (assistantMessageId: string) => {
    setData((current) => ({
      ...current,
      status: "idle",
      error: null,
      canSubmit: true,
      messages: current.messages.map((message) =>
        message.id === assistantMessageId && message.role === "assistant"
          ? {
              ...message,
              content: completedAnswer,
              status: "complete",
              error: undefined,
            }
          : message,
      ),
    }));
    // Each review state mounts with its final status. This avoids triggering
    // the section's native completion announcement during fixture navigation.
    setSectionKey((key) => key + 1);
  };

  const conversation: ContextualLookupConversationViewModel = {
    data,
    actions: {
      // Only the section is mounted; submission and dictation belong to the
      // separate composer and must not start live work in this fixture.
      submit: () => undefined,
      cancel: () => undefined,
      retry: (assistantMessageId) => {
        const message = data.messages.find(
          (item) => item.id === assistantMessageId && item.role === "assistant",
        );
        if (message?.status === "error" && message.error?.retryable) {
          completeAnswer(assistantMessageId);
        }
      },
      reset: () => {
        setData(makeData(initialState));
        setSectionKey((key) => key + 1);
      },
    },
  };

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingVertical: 16 }}
      keyboardShouldPersistTaps="handled"
    >
      <DictionaryConversationSection
        key={sectionKey}
        conversation={conversation}
      />
      <View className="mx-4 flex-row flex-wrap items-center gap-3">
        <Text className="text-xs text-text-muted">Fixture controls</Text>
        <IconButton
          accessibilityLabel="Reset fixture"
          icon={<RotateCcw size={16} color={colors.text.primary} />}
          onPress={conversation.actions.reset}
        />
        {data.status === "streaming" ? (
          <IconButton
            accessibilityLabel="Complete answer locally"
            icon={<Check size={16} color={colors.text.primary} />}
            onPress={() => completeAnswer("storybook-answer-1")}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

export const CompletedTurnsLight = {
  render: () => <DictionaryConversationFixture initialState="completed" />,
  parameters: { theme: "light" },
};

export const CompletedTurnsDark = {
  ...CompletedTurnsLight,
  parameters: { theme: "dark" },
};

export const InitialThinkingLight = {
  render: () => <DictionaryConversationFixture initialState="thinking" />,
  parameters: { theme: "light" },
};

export const InitialThinkingDark = {
  ...InitialThinkingLight,
  parameters: { theme: "dark" },
};

export const PartialStreamingLight = {
  render: () => <DictionaryConversationFixture initialState="streaming" />,
  parameters: { theme: "light" },
};

export const PartialStreamingDark = {
  ...PartialStreamingLight,
  parameters: { theme: "dark" },
};

export const RetainedPartialFailureLight = {
  render: () => <DictionaryConversationFixture initialState="partial-error" />,
  parameters: { theme: "light" },
};

export const RetainedPartialFailureDark = {
  ...RetainedPartialFailureLight,
  parameters: { theme: "dark" },
};

export const NonretryableFailureLight = {
  render: () => (
    <DictionaryConversationFixture initialState="nonretryable-error" />
  ),
  parameters: { theme: "light" },
};

export const NonretryableFailureDark = {
  ...NonretryableFailureLight,
  parameters: { theme: "dark" },
};

export const InitialErrorLight = {
  render: () => <DictionaryConversationFixture initialState="initial-error" />,
  parameters: { theme: "light" },
};

export const InitialErrorDark = {
  ...InitialErrorLight,
  parameters: { theme: "dark" },
};
