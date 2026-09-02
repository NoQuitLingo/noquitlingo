import React, { memo, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { Mic, RefreshCw, Send, Square } from "lucide-react-native";
import type { ContextualLookupConversationViewModel } from "@lumoralingo/shared";

import { StreamingSimpleMarkdown } from "./StreamingSimpleMarkdown";
import { showNativeAlert } from "./ui/nativeDialog";
import { useRealtimeDictation } from "../features/contextualLookup/useRealtimeDictation";
import { colorTokens, rgbaToken } from "../styles/tokens";

const MAX_QUESTION_CHARS = 1000;
const COUNT_HINT_CHARS = 800;

const styles = StyleSheet.create({
  section: {
    marginHorizontal: 16,
    marginBottom: 16,
    padding: 12,
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colorTokens.border.default,
    borderRadius: 12,
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.72),
  },
  row: { flexDirection: "row" },
  userRow: { justifyContent: "flex-end" },
  assistantRow: { justifyContent: "flex-start" },
  bubble: {
    maxWidth: "90%",
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  userBubble: {
    borderBottomRightRadius: 4,
    backgroundColor: colorTokens.action.primaryBg,
  },
  assistantBubble: {
    width: "90%",
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colorTokens.border.subtle,
    backgroundColor: colorTokens.surface.card,
  },
  userText: { color: colorTokens.text.inverse, fontSize: 14, lineHeight: 20 },
  assistantText: {
    color: colorTokens.text.secondary,
    fontSize: 14,
    lineHeight: 21,
  },
  streaming: { flexDirection: "row", alignItems: "center", gap: 8 },
  error: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colorTokens.border.subtle,
  },
  errorText: { color: colorTokens.status.errorFg, fontSize: 12 },
  retry: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colorTokens.status.errorFg,
  },
  retryText: {
    color: colorTokens.status.errorFg,
    fontSize: 12,
    fontWeight: "600",
  },
  notice: { color: colorTokens.text.muted, fontSize: 12, textAlign: "center" },
  composerShell: {
    flexShrink: 0,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.raised,
  },
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
  },
  input: {
    flex: 1,
    alignSelf: "center",
    minHeight: 24,
    maxHeight: 84,
    paddingHorizontal: 0,
    paddingVertical: 2,
    color: colorTokens.text.primary,
    fontSize: 16,
    lineHeight: 22,
    textAlignVertical: "center",
  },
  send: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colorTokens.action.primaryBg,
  },
  sendDisabled: { opacity: 0.4 },
  dictation: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colorTokens.border.subtle,
    backgroundColor: colorTokens.surface.canvas,
  },
  dictationListening: {
    borderColor: rgbaToken(colorTokens.status.errorRgb, 0.45),
    backgroundColor: rgbaToken(colorTokens.status.errorRgb, 0.1),
  },
  dictationPressed: { opacity: 0.7 },
  composerMeta: {
    minHeight: 16,
    marginTop: 4,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  metaText: { color: colorTokens.text.muted, fontSize: 10 },
  metaError: { color: colorTokens.status.errorFg },
});

interface ConversationProps {
  conversation: ContextualLookupConversationViewModel;
}

interface ConversationSectionProps extends ConversationProps {
  onLatestUserLayout?: (relativeY: number | null) => void;
}

export const DictionaryConversationSection = memo(
  function DictionaryConversationSection({
    conversation,
    onLatestUserLayout,
  }: ConversationSectionProps) {
    const previousStatusRef = useRef(conversation.data.status);
    const sectionYRef = useRef<number | null>(null);
    const latestUserRowYRef = useRef<number | null>(null);
    const latestUserMessageId = [...conversation.data.messages]
      .reverse()
      .find((message) => message.role === "user")?.id;

    const publishLatestLayout = () => {
      const sectionY = sectionYRef.current;
      const rowY = latestUserRowYRef.current;
      onLatestUserLayout?.(
        sectionY === null || rowY === null ? null : sectionY + rowY,
      );
    };

    useEffect(() => {
      latestUserRowYRef.current = null;
      onLatestUserLayout?.(null);
    }, [latestUserMessageId, onLatestUserLayout]);

    useEffect(() => {
      if (
        previousStatusRef.current !== "limit_reached" &&
        conversation.data.status === "limit_reached"
      ) {
        void showNativeAlert({
          title: "Follow-up limit reached",
          message: `This lookup reached the ${conversation.data.maxTurns}-question limit.`,
          dedupeKey: "contextual-lookup-limit-reached",
        });
      }
      if (
        previousStatusRef.current === "streaming" &&
        conversation.data.status !== "streaming"
      ) {
        AccessibilityInfo.announceForAccessibility(
          conversation.data.status === "error"
            ? "Follow-up answer failed."
            : "Follow-up answer complete.",
        );
      }
      previousStatusRef.current = conversation.data.status;
    }, [conversation.data.maxTurns, conversation.data.status]);

    const { messages, status, error } = conversation.data;
    if (messages.length === 0 && !error && status !== "limit_reached") {
      return null;
    }

    return (
      <View
        accessibilityLabel="Follow-up conversation"
        style={styles.section}
        onLayout={(event: LayoutChangeEvent) => {
          sectionYRef.current = event.nativeEvent.layout.y;
          publishLatestLayout();
        }}
      >
        {messages.map((message) => {
          const isLatestUser = message.id === latestUserMessageId;
          return (
            <View
              key={message.id}
              testID={isLatestUser ? "dictionary-latest-user-turn" : undefined}
              onLayout={
                isLatestUser
                  ? (event: LayoutChangeEvent) => {
                      latestUserRowYRef.current = event.nativeEvent.layout.y;
                      publishLatestLayout();
                    }
                  : undefined
              }
              style={[
                styles.row,
                message.role === "user" ? styles.userRow : styles.assistantRow,
              ]}
            >
              <View
                style={[
                  styles.bubble,
                  message.role === "user"
                    ? styles.userBubble
                    : styles.assistantBubble,
                ]}
              >
                {message.role === "user" ? (
                  <Text style={styles.userText}>{message.content}</Text>
                ) : message.content ? (
                  <StreamingSimpleMarkdown
                    compact
                    isStreaming={message.status === "streaming"}
                    revealKey={message.id}
                    style={styles.assistantText}
                  >
                    {message.content}
                  </StreamingSimpleMarkdown>
                ) : message.status === "streaming" ? (
                  <View style={styles.streaming}>
                    <ActivityIndicator
                      size="small"
                      color={colorTokens.action.primaryBg}
                    />
                    <Text style={styles.notice}>Thinking…</Text>
                  </View>
                ) : null}

                {message.role === "assistant" &&
                message.status === "streaming" &&
                message.content ? (
                  <ActivityIndicator
                    accessibilityLabel="Generating follow-up answer"
                    size="small"
                    color={colorTokens.action.primaryBg}
                  />
                ) : null}

                {message.role === "assistant" && message.status === "error" ? (
                  <View accessibilityRole="alert" style={styles.error}>
                    <Text style={styles.errorText}>
                      {message.error?.message || "The follow-up answer failed."}
                    </Text>
                    {message.error?.retryable ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Retry follow-up answer"
                        onPress={() => conversation.actions.retry(message.id)}
                        style={styles.retry}
                      >
                        <RefreshCw
                          size={13}
                          color={colorTokens.status.errorFg}
                        />
                        <Text style={styles.retryText}>Retry</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            </View>
          );
        })}
        {error && messages.length === 0 ? (
          <Text accessibilityRole="alert" style={styles.errorText}>
            {error.message}
          </Text>
        ) : null}
      </View>
    );
  },
);

interface ComposerProps extends ConversationProps {
  sessionKey: string;
}

export const DictionaryConversationComposer = memo(
  function DictionaryConversationComposer({
    conversation,
    sessionKey,
  }: ComposerProps) {
    const [question, setQuestion] = useState("");
    useEffect(() => setQuestion(""), [sessionKey]);

    const dictation = useRealtimeDictation({
      disabled: !conversation.data.canSubmit,
      maxChars: MAX_QUESTION_CHARS,
      onChange: setQuestion,
      sessionKey,
      value: question,
    });

    const normalized = question.trim();
    const canSend =
      conversation.data.canSubmit && Boolean(normalized) && !dictation.isActive;
    const showComposerMeta = Boolean(
      conversation.data.status === "streaming" ||
      dictation.isActive ||
      dictation.error ||
      question.length >= COUNT_HINT_CHARS,
    );
    const submit = () => {
      if (!canSend) return;
      Keyboard.dismiss();
      conversation.actions.submit(normalized);
      setQuestion("");
    };

    return (
      <View style={styles.composerShell}>
        <View testID="dictionary-conversation-composer" style={styles.composer}>
          <TextInput
            accessibilityLabel="Ask a follow-up question"
            placeholder="Ask about this word or phrase…"
            placeholderTextColor={colorTokens.text.muted}
            multiline
            maxLength={MAX_QUESTION_CHARS}
            value={question}
            onChangeText={setQuestion}
            editable={!dictation.isActive}
            style={styles.input}
          />
          {dictation.available ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                dictation.phase === "listening"
                  ? "Stop voice input"
                  : dictation.phase === "connecting"
                    ? "Cancel voice input"
                    : dictation.phase === "finalizing"
                      ? "Finishing voice input"
                      : "Start voice input"
              }
              accessibilityState={{
                disabled:
                  dictation.phase === "finalizing" ||
                  (!dictation.canStart && !dictation.isActive),
                selected: dictation.isActive,
              }}
              disabled={
                dictation.phase === "finalizing" ||
                (!dictation.canStart && !dictation.isActive)
              }
              hitSlop={8}
              onPress={() => {
                if (dictation.isActive) void dictation.stop();
                else void dictation.start();
              }}
              style={({ pressed }) => [
                styles.dictation,
                dictation.phase === "listening" && styles.dictationListening,
                pressed && styles.dictationPressed,
              ]}
            >
              {dictation.phase === "connecting" ||
              dictation.phase === "finalizing" ? (
                <ActivityIndicator
                  size="small"
                  color={colorTokens.text.secondary}
                />
              ) : dictation.phase === "listening" ? (
                <Square
                  size={14}
                  fill={colorTokens.status.errorFg}
                  color={colorTokens.status.errorFg}
                />
              ) : (
                <Mic size={17} color={colorTokens.text.secondary} />
              )}
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send follow-up question"
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            hitSlop={8}
            onPress={submit}
            style={[styles.send, !canSend && styles.sendDisabled]}
          >
            {conversation.data.status === "streaming" ? (
              <ActivityIndicator
                size="small"
                color={colorTokens.text.inverse}
              />
            ) : (
              <Send size={17} color={colorTokens.text.inverse} />
            )}
          </Pressable>
        </View>
        {showComposerMeta ? (
          <View style={styles.composerMeta}>
            <Text
              accessibilityLiveRegion="polite"
              style={[
                styles.metaText,
                dictation.error ? styles.metaError : undefined,
              ]}
            >
              {dictation.phase === "connecting"
                ? "Connecting voice input…"
                : dictation.phase === "listening"
                  ? "Listening… Tap stop when finished."
                  : dictation.phase === "finalizing"
                    ? "Finishing transcription…"
                    : dictation.error
                      ? dictation.error
                      : conversation.data.status === "streaming"
                        ? "Answering…"
                        : null}
            </Text>
            {question.length >= COUNT_HINT_CHARS ? (
              <Text style={styles.metaText}>
                {question.length}/{MAX_QUESTION_CHARS}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  },
);
