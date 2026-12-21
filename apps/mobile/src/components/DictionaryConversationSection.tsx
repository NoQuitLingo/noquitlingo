import React, {
  memo,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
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
  type StyleProp,
  type TextStyle,
} from "react-native";
import Animated from "react-native-reanimated";
import { Mic, Send, Square } from "lucide-react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getActionFailureFeedback,
  type ContextualLookupConversationViewModel,
  type RealtimeDictationPhase,
} from "@lumoralingo/shared";
import { isUsageErrorCode } from "@lumoralingo/api";

import { StreamingSimpleMarkdown } from "./StreamingSimpleMarkdown";
import { ReviewHelpDisclosure } from "./ReviewHelpDisclosure";
import { showNativeAlert } from "./ui/nativeDialog";
import { showNativeNotice } from "./ui/nativeNotice";
import { StyledPressable } from "./ui/StyledPressable";
import { ReadFailureRow } from "./ui/ReadFailureRow";
import { useLookupDictation } from "../features/contextualLookup/useLookupDictation";
import { rgbaToken } from "../styles/tokens";
import { useMobileTheme, useThemedStyles } from "../theme/mobileThemeContext";
import { createThemedStyles } from "../theme/mobileTheme";

const MAX_QUESTION_CHARS = 1000;
const COUNT_HINT_CHARS = 800;

export const CompactLookupKeyboardContext = React.createContext(false);

const styles = createThemedStyles(({ colors }) => ({
  section: {
    marginHorizontal: 16,
    marginBottom: 16,
    padding: 12,
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    borderRadius: 12,
    backgroundColor: rgbaToken(colors.surface.raisedRgb, 0.72),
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
    backgroundColor: colors.action.primaryBg,
  },
  assistantBubble: {
    width: "90%",
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.subtle,
    backgroundColor: colors.surface.card,
  },
  userText: { color: colors.text.inverse, fontSize: 14, lineHeight: 20 },
  assistantText: {
    color: colors.text.primary,
    fontSize: 14,
    lineHeight: 21,
  },
  streaming: { flexDirection: "row", alignItems: "center", gap: 8 },
  error: {
    marginTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border.subtle,
  },
  notice: { color: colors.text.muted, fontSize: 12, textAlign: "center" },
  composerShell: {
    flexShrink: 0,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border.default,
    backgroundColor: colors.surface.raised,
  },
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
  },
  input: {
    flex: 1,
    alignSelf: "center",
    minHeight: 24,
    maxHeight: 84,
    paddingHorizontal: 0,
    paddingVertical: 2,
    color: colors.text.primary,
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
    backgroundColor: colors.action.primaryBg,
  },
  sendDisabled: { opacity: 0.4 },
  dictation: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.subtle,
    backgroundColor: colors.surface.canvas,
  },
  dictationListening: {
    borderColor: rgbaToken(colors.status.errorRgb, 0.45),
    backgroundColor: rgbaToken(colors.status.errorRgb, 0.1),
  },
  dictationPressed: { opacity: 0.7 },
  dictationPreviewPress: {
    borderColor: colors.action.primaryBg,
    backgroundColor: colors.action.primaryBg,
  },
  composerMeta: {
    minHeight: 16,
    marginTop: 4,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  metaText: { color: colors.text.muted, fontSize: 10 },
}));

interface ConversationProps {
  conversation: ContextualLookupConversationViewModel;
}

interface ConversationSectionProps extends ConversationProps {
  onBeforeResponse?: (eventId: string) => Promise<boolean>;
  disclosureIdentity?: string;
  onLatestUserLayout?: (relativeY: number | null) => void;
}

export const DictionaryConversationSection = memo(
  function DictionaryConversationSection({
    conversation,
    onLatestUserLayout,
    onBeforeResponse,
    disclosureIdentity,
  }: ConversationSectionProps) {
    const { t, formatMessage } = useI18n();
    const { colors } = useMobileTheme();
    const themedStyles = useThemedStyles(styles);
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
          title: describeMessage("dictionary:conversation.limitTitle"),
          message: describeMessage("dictionary:conversation.limitMessage", {
            maxTurns: conversation.data.maxTurns,
          }),
          dedupeKey: "contextual-lookup-limit-reached",
        });
      }
      if (
        previousStatusRef.current === "streaming" &&
        conversation.data.status !== "streaming"
      ) {
        AccessibilityInfo.announceForAccessibility(
          conversation.data.status === "error"
            ? t("dictionary:conversation.answerFailedAnnouncement")
            : t("dictionary:conversation.answerCompleteAnnouncement"),
        );
      }
      previousStatusRef.current = conversation.data.status;
    }, [conversation.data.maxTurns, conversation.data.status, t]);

    const { messages, status, error } = conversation.data;
    if (messages.length === 0 && !error && status !== "limit_reached") {
      return null;
    }

    return (
      <View
        accessibilityLabel={t("dictionary:conversation.label")}
        style={themedStyles.section}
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
                themedStyles.row,
                message.role === "user"
                  ? themedStyles.userRow
                  : themedStyles.assistantRow,
              ]}
            >
              <View
                style={[
                  themedStyles.bubble,
                  message.role === "user"
                    ? themedStyles.userBubble
                    : themedStyles.assistantBubble,
                ]}
              >
                {message.role === "user" ? (
                  <Text style={themedStyles.userText}>{message.content}</Text>
                ) : message.content ? (
                  <ReviewHelpDisclosure
                    identity={JSON.stringify([
                      disclosureIdentity,
                      "follow_up",
                      message.id,
                    ])}
                    available={Boolean(message.content.trim())}
                    onExpose={onBeforeResponse}
                  >
                    <StreamingSimpleMarkdown
                      compact
                      isStreaming={message.status === "streaming"}
                      revealKey={message.id}
                      style={themedStyles.assistantText}
                    >
                      {message.content}
                    </StreamingSimpleMarkdown>
                  </ReviewHelpDisclosure>
                ) : message.status === "streaming" ? (
                  <View style={themedStyles.streaming}>
                    <ActivityIndicator
                      size="small"
                      color={colors.action.primaryBg}
                    />
                    <Text style={themedStyles.notice}>
                      {t("dictionary:conversation.thinking")}
                    </Text>
                  </View>
                ) : null}

                {message.role === "assistant" &&
                message.status === "streaming" &&
                message.content ? (
                  <ActivityIndicator
                    accessibilityLabel={t("dictionary:conversation.generating")}
                    size="small"
                    color={colors.action.primaryBg}
                  />
                ) : null}

                {message.role === "assistant" && message.status === "error" ? (
                  <View
                    style={message.content ? themedStyles.error : undefined}
                  >
                    <ReadFailureRow
                      message={
                        isUsageErrorCode(message.error?.code)
                          ? formatMessage(
                              getActionFailureFeedback(message.error)
                                .messageDescriptor,
                            )
                          : t(
                              message.content
                                ? "dictionary:conversation.mobile.interrupted"
                                : "dictionary:conversation.mobile.answerUnavailable",
                            )
                      }
                      onRetry={
                        message.error?.retryable &&
                        conversation.data.status !== "streaming"
                          ? () => conversation.actions.retry(message.id)
                          : undefined
                      }
                      retryAccessibilityLabel={t(
                        "dictionary:conversation.retryLabel",
                      )}
                    />
                  </View>
                ) : null}
              </View>
            </View>
          );
        })}
        {error && messages.length === 0 ? (
          <ReadFailureRow
            message={
              isUsageErrorCode(error.code)
                ? formatMessage(
                    getActionFailureFeedback(error).messageDescriptor,
                  )
                : t("dictionary:conversation.mobile.answerUnavailable")
            }
          />
        ) : null}
      </View>
    );
  },
);

interface ComposerProps extends ConversationProps {
  sessionKey: string;
  placeholder?: string;
  enableDictation?: boolean;
}

export const DictionaryConversationComposer = memo(
  function DictionaryConversationComposer({
    conversation,
    sessionKey,
    placeholder,
    enableDictation = true,
  }: ComposerProps) {
    const [question, setQuestion] = useState("");
    const currentSession = useRef(sessionKey);
    currentSession.current = sessionKey;
    useEffect(() => setQuestion(""), [sessionKey]);

    const dictation = useLookupDictation({
      disabled: !enableDictation || !conversation.data.canSubmit,
      maxChars: MAX_QUESTION_CHARS,
      onChange: setQuestion,
      sessionKey,
      value: question,
    });

    useEffect(() => {
      if (!dictation.error) return;
      showNativeNotice({
        message: dictation.error,
        tone: "warning",
        dedupeKey: "lookup-dictation-error",
      });
    }, [dictation.error]);

    const normalized = question.trim();
    const canSend =
      conversation.data.canSubmit && Boolean(normalized) && !dictation.isActive;
    const submit = () => {
      if (!canSend) return;
      Keyboard.dismiss();
      const accepted = conversation.actions.submitAccepted
        ? conversation.actions.submitAccepted(normalized)
        : conversation.actions.submit(normalized);
      if (accepted) {
        void accepted
          .then((ok) => {
            if (ok && currentSession.current === sessionKey)
              setQuestion((draft) =>
                draft.trim() === normalized ? "" : draft,
              );
          })
          .catch(() => undefined);
      } else setQuestion("");
    };

    return (
      <DictionaryConversationComposerView
        question={question}
        placeholder={placeholder}
        onChange={setQuestion}
        onSubmit={submit}
        canSend={canSend}
        answering={conversation.data.status === "streaming"}
        dictation={
          enableDictation && dictation.available
            ? {
                phase: dictation.phase,
                canStart: dictation.canStart,
                isActive: dictation.isActive,
                onPress: () => {
                  if (dictation.isActive) void dictation.stop();
                  else void dictation.start();
                },
              }
            : undefined
        }
      />
    );
  },
);

interface ComposerViewProps {
  question: string;
  placeholder?: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  canSend: boolean;
  answering?: boolean;
  controlsStyle?: ComponentProps<typeof Animated.View>["style"];
  inputStyle?: StyleProp<TextStyle>;
  dictation?: {
    phase: RealtimeDictationPhase;
    canStart: boolean;
    isActive: boolean;
    onPress: () => void;
    pressed?: boolean;
  };
}

/** The real composer controls, without any recording, lookup or network effects. */
export function DictionaryConversationComposerView({
  question,
  placeholder,
  onChange,
  onSubmit,
  canSend,
  answering = false,
  controlsStyle,
  inputStyle,
  dictation,
}: ComposerViewProps) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const compactKeyboard = React.useContext(CompactLookupKeyboardContext);
  const showComposerMeta = answering || question.length >= COUNT_HINT_CHARS;
  const controls = (
    <>
      <TextInput
        accessibilityLabel={t("dictionary:conversation.askLabel")}
        placeholder={placeholder ?? t("dictionary:conversation.askPlaceholder")}
        placeholderTextColor={colors.text.muted}
        multiline
        maxLength={MAX_QUESTION_CHARS}
        value={question}
        onChangeText={onChange}
        editable={!dictation?.isActive}
        style={[
          themedStyles.input,
          compactKeyboard && { maxHeight: 48 },
          inputStyle,
        ]}
      />
      {dictation ? (
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={
            dictation.phase === "listening"
              ? t("dictionary:conversation.stopVoice")
              : dictation.phase === "connecting"
                ? t("dictionary:conversation.cancelVoice")
                : dictation.phase === "finalizing"
                  ? t("dictionary:conversation.finishingVoice")
                  : t("dictionary:conversation.startVoice")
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
          onPress={dictation.onPress}
          style={({ pressed }) => [
            themedStyles.dictation,
            dictation.phase === "listening" && themedStyles.dictationListening,
            pressed && themedStyles.dictationPressed,
            dictation.pressed && themedStyles.dictationPreviewPress,
          ]}
        >
          {dictation.phase === "connecting" ||
          dictation.phase === "finalizing" ? (
            <ActivityIndicator size="small" color={colors.text.secondary} />
          ) : dictation.phase === "listening" ? (
            <Square
              size={14}
              fill={colors.status.errorFg}
              color={colors.status.errorFg}
            />
          ) : (
            <Mic
              size={17}
              color={
                dictation.pressed ? colors.text.inverse : colors.text.secondary
              }
            />
          )}
        </StyledPressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("dictionary:conversation.send")}
        accessibilityState={{ disabled: !canSend }}
        disabled={!canSend}
        hitSlop={8}
        onPress={onSubmit}
        style={[themedStyles.send, !canSend && themedStyles.sendDisabled]}
      >
        {answering ? (
          <ActivityIndicator size="small" color={colors.text.inverse} />
        ) : (
          <Send size={17} color={colors.text.inverse} />
        )}
      </Pressable>
    </>
  );
  return (
    <View
      style={[
        themedStyles.composerShell,
        compactKeyboard && { paddingTop: 4, paddingBottom: 4 },
      ]}
    >
      {controlsStyle ? (
        <Animated.View
          testID="dictionary-conversation-composer"
          style={[themedStyles.composer, controlsStyle]}
        >
          {controls}
        </Animated.View>
      ) : (
        <View
          testID="dictionary-conversation-composer"
          style={themedStyles.composer}
        >
          {controls}
        </View>
      )}
      {showComposerMeta ? (
        <View style={themedStyles.composerMeta}>
          <Text accessibilityLiveRegion="polite" style={themedStyles.metaText}>
            {answering ? t("dictionary:conversation.answering") : null}
          </Text>
          {question.length >= COUNT_HINT_CHARS ? (
            <Text style={themedStyles.metaText}>
              {t("dictionary:conversation.characterCount", {
                formattedCount: formatter.formatNumber(question.length),
                formattedMaximum: formatter.formatNumber(MAX_QUESTION_CHARS),
              })}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
