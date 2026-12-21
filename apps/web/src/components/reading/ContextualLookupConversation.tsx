import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Loader2, Mic, RefreshCw, Send, Square } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getActionFailureFeedback,
  type ContextualLookupConversationViewModel,
} from "@lumoralingo/shared";
import { isUsageErrorCode } from "@lumoralingo/api";

import { useRealtimeDictation } from "../../contextualLookup/useRealtimeDictation";
import { useToast } from "../ui/Toast";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { ReviewHelpDisclosure } from "./ReviewHelpDisclosure";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

const MAX_QUESTION_CHARS = 1000;
const COUNT_HINT_CHARS = 800;

const messageMarkdownComponents = {
  p: ({ children }: { children?: ReactNode }) => (
    <p className="mb-2 last:mb-0">{children}</p>
  ),
  ul: ({ children }: { children?: ReactNode }) => (
    <ul className="mb-2 list-disc space-y-1 ps-4">{children}</ul>
  ),
  ol: ({ children }: { children?: ReactNode }) => (
    <ol className="mb-2 list-decimal space-y-1 ps-4">{children}</ol>
  ),
  li: ({ children }: { children?: ReactNode }) => <li>{children}</li>,
  strong: ({ children }: { children?: ReactNode }) => (
    <strong className="font-semibold text-text-primary">{children}</strong>
  ),
  code: ({ children }: { children?: ReactNode }) => (
    <code className="rounded bg-surface-canvas px-1 font-mono text-xs text-action-primary-bg">
      {children}
    </code>
  ),
};

interface ConversationProps {
  conversation: ContextualLookupConversationViewModel;
}

export interface ContextualLookupConversationHandle {
  getLatestUserRow: () => HTMLDivElement | null;
}

export const ContextualLookupConversation = forwardRef<
  ContextualLookupConversationHandle,
  ConversationProps & {
    onBeforeResponse?: (eventId: string) => Promise<boolean>;
    disclosureIdentity?: string;
  }
>(function ContextualLookupConversation(
  { conversation, onBeforeResponse, disclosureIdentity },
  ref,
) {
  const { t, formatMessage } = useI18n();
  const { messages, status, error, maxTurns } = conversation.data;
  const { addToast } = useToast();
  const previousStatusRef = useRef(status);
  const latestUserRowRef = useRef<HTMLDivElement | null>(null);
  const reportedErrorKeysRef = useRef(new Set<string>());
  const latestUserMessageId = [...messages]
    .reverse()
    .find((message) => message.role === "user")?.id;

  useImperativeHandle(
    ref,
    () => ({ getLatestUserRow: () => latestUserRowRef.current }),
    [],
  );

  useEffect(() => {
    for (const message of messages) {
      if (message.status !== "error" || !message.error) continue;
      const key = `${message.id}:${message.error.code}`;
      if (reportedErrorKeysRef.current.has(key)) continue;
      reportedErrorKeysRef.current.add(key);
      reportWebActionFailure(
        { code: message.error.code },
        {
          operation: "contextual_lookup.follow_up",
          severity: message.error.retryable ? "warning" : "error",
        },
      );
    }
    if (error && messages.length === 0) {
      const key = `conversation:${error.code}`;
      if (!reportedErrorKeysRef.current.has(key)) {
        reportedErrorKeysRef.current.add(key);
        reportWebActionFailure(
          { code: error.code },
          {
            operation: "contextual_lookup.conversation.start",
            severity: error.retryable ? "warning" : "error",
          },
        );
      }
    }
  }, [error, messages]);

  useEffect(() => {
    if (
      previousStatusRef.current !== "limit_reached" &&
      status === "limit_reached"
    ) {
      addToast(
        t("dictionary:conversation.limitMessage", { maxTurns }),
        "warning",
      );
    }
    previousStatusRef.current = status;
  }, [addToast, maxTurns, status, t]);

  if (messages.length === 0 && !error && status !== "limit_reached") {
    return null;
  }

  return (
    <section
      aria-label={t("dictionary:conversation.label")}
      className="mx-4 mb-4 space-y-3 rounded-xl border border-border-default bg-surface-raised/25 p-3"
    >
      {messages.map((message) => {
        const isLatestUser = message.id === latestUserMessageId;
        return (
          <div
            key={message.id}
            ref={isLatestUser ? latestUserRowRef : undefined}
            data-testid={
              isLatestUser ? "contextual-latest-user-turn" : undefined
            }
            className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`max-w-[90%] rounded-2xl px-3 py-2 text-sm leading-relaxed ${
                message.role === "user"
                  ? "rounded-br-sm bg-action-primary-bg text-text-inverse"
                  : "rounded-bl-sm border border-border-subtle bg-surface-card text-text-secondary"
              }`}
            >
              {message.role === "assistant" ? (
                message.content ? (
                  <ReviewHelpDisclosure
                    identity={JSON.stringify([
                      disclosureIdentity,
                      "follow_up",
                      message.id,
                    ])}
                    available={Boolean(message.content.trim())}
                    onExpose={onBeforeResponse}
                  >
                    <StreamingMarkdown
                      components={messageMarkdownComponents}
                      isStreaming={message.status === "streaming"}
                      revealKey={message.id}
                    >
                      {message.content}
                    </StreamingMarkdown>
                  </ReviewHelpDisclosure>
                ) : message.status === "streaming" ? (
                  <span className="inline-flex items-center gap-2 text-text-muted">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />{" "}
                    {t("dictionary:conversation.thinking")}
                  </span>
                ) : null
              ) : (
                <span className="whitespace-pre-wrap">{message.content}</span>
              )}

              {message.role === "assistant" &&
              message.status === "streaming" &&
              message.content ? (
                <Loader2
                  aria-label={t("dictionary:conversation.generating")}
                  className="mt-2 h-3.5 w-3.5 animate-spin text-action-primary-bg"
                />
              ) : null}

              {message.role === "assistant" && message.status === "error" ? (
                <div
                  role="alert"
                  className="mt-2 border-t border-border-subtle pt-2 text-xs text-status-error-fg"
                >
                  <p>
                    {isUsageErrorCode(message.error?.code)
                      ? formatMessage(
                          getActionFailureFeedback(message.error)
                            .messageDescriptor,
                        )
                      : t("dictionary:conversation.answerFailed")}
                  </p>
                  {message.error?.retryable ? (
                    <button
                      type="button"
                      onClick={() => conversation.actions.retry(message.id)}
                      className="mt-2 inline-flex items-center gap-1 rounded-lg border border-status-error-fg/30 px-2 py-1 font-semibold hover:bg-status-error-fg/10"
                    >
                      <RefreshCw className="h-3 w-3" />{" "}
                      {t("common:actions.retry")}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}

      {error && messages.length === 0 ? (
        <p role="alert" className="text-xs text-status-error-fg">
          {isUsageErrorCode(error.code)
            ? formatMessage(getActionFailureFeedback(error).messageDescriptor)
            : t("dictionary:conversation.startFailed")}
        </p>
      ) : null}
    </section>
  );
});

ContextualLookupConversation.displayName = "ContextualLookupConversation";

interface ComposerProps extends ConversationProps {
  sessionKey: string;
  placeholder?: string;
  enableDictation?: boolean;
  sampleQuestion?: string;
}

export function ContextualLookupComposer({
  conversation,
  sessionKey,
  placeholder,
  enableDictation = true,
  sampleQuestion,
}: ComposerProps) {
  const { t, formatter } = useI18n();
  const { addToast, dismissToast } = useToast();
  const [question, setQuestion] = useState("");
  const currentSession = useRef(sessionKey);
  useLayoutEffect(() => {
    currentSession.current = sessionKey;
  }, [sessionKey]);
  useEffect(() => setQuestion(""), [sessionKey]);

  const liveDictation = useRealtimeDictation({
    disabled:
      sampleQuestion !== undefined ||
      !enableDictation ||
      !conversation.data.canSubmit,
    maxChars: MAX_QUESTION_CHARS,
    onChange: setQuestion,
    sessionKey,
    value: question,
  });
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    if (!speaking || !sampleQuestion) return;
    const words = sampleQuestion.split(" ");
    let end = 0;
    const timer = setInterval(() => {
      end++;
      setQuestion(words.slice(0, end).join(" "));
      if (end >= words.length) setSpeaking(false);
    }, 160);
    return () => clearInterval(timer);
  }, [speaking, sampleQuestion]);
  const dictation =
    sampleQuestion === undefined
      ? liveDictation
      : {
          available: true,
          phase: speaking ? "listening" : "idle",
          isActive: speaking,
          canStart: conversation.data.canSubmit,
          error: null,
          start: () => setSpeaking(true),
          stop: () => setSpeaking(false),
        };
  useEffect(() => {
    if (!dictation.error) return;
    const notice = addToast(dictation.error, "warning");
    return () => dismissToast(notice);
  }, [addToast, dictation.error, dismissToast]);

  const normalizedQuestion = question.trim();
  const tooLong = question.length > MAX_QUESTION_CHARS;
  const canSend =
    conversation.data.canSubmit &&
    Boolean(normalizedQuestion) &&
    !tooLong &&
    !dictation.isActive;

  const submit = () => {
    if (!canSend) return;
    const accepted = conversation.actions.submitAccepted
      ? conversation.actions.submitAccepted(normalizedQuestion)
      : conversation.actions.submit(normalizedQuestion);
    if (accepted) {
      void accepted
        .then((ok) => {
          if (ok && currentSession.current === sessionKey)
            setQuestion((draft) =>
              draft.trim() === normalizedQuestion ? "" : draft,
            );
        })
        .catch(() => undefined);
    } else setQuestion("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return;
    }
    event.preventDefault();
    submit();
  };

  return (
    <div className="shrink-0 border-t border-border-default bg-surface-canvas/95 px-4 py-3 md:bg-surface-canvas">
      <div className="flex items-end gap-2 rounded-xl border border-border-default bg-surface-card px-3 py-1.5 focus-within:border-action-primary-bg">
        <textarea
          aria-label={t("dictionary:conversation.askLabel")}
          placeholder={
            placeholder ?? t("dictionary:conversation.askPlaceholder")
          }
          rows={1}
          maxLength={MAX_QUESTION_CHARS}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={handleKeyDown}
          readOnly={dictation.isActive}
          className="max-h-[calc(3lh+0.5rem)] min-h-8 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1 text-base leading-6 text-text-primary outline-none [field-sizing:content] placeholder:text-text-muted placeholder-shown:h-8"
        />
        {enableDictation && dictation.available ? (
          <button
            type="button"
            aria-label={
              dictation.phase === "listening"
                ? t("dictionary:conversation.stopVoice")
                : dictation.phase === "connecting"
                  ? t("dictionary:conversation.cancelVoice")
                  : dictation.phase === "finalizing"
                    ? t("dictionary:conversation.finishingVoice")
                    : t("dictionary:conversation.startVoice")
            }
            aria-pressed={dictation.isActive}
            aria-busy={
              dictation.phase === "connecting" ||
              dictation.phase === "finalizing" ||
              undefined
            }
            disabled={
              dictation.phase === "finalizing" ||
              (!dictation.canStart && !dictation.isActive)
            }
            onClick={() => {
              if (dictation.isActive) void dictation.stop();
              else void dictation.start();
            }}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              dictation.phase === "listening"
                ? "border-status-error-fg/40 bg-status-error-fg/10 text-status-error-fg"
                : "border-border-subtle text-text-secondary hover:bg-surface-raisedHover"
            }`}
          >
            {dictation.phase === "connecting" ||
            dictation.phase === "finalizing" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : dictation.phase === "listening" ? (
              <Square className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </button>
        ) : null}
        <button
          type="button"
          aria-label={t("dictionary:conversation.send")}
          disabled={!canSend}
          onClick={submit}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-action-primary-bg text-text-inverse transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
        >
          {conversation.data.status === "streaming" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
        </button>
      </div>
      {conversation.data.status === "streaming" ||
      question.length >= COUNT_HINT_CHARS ? (
        <div className="mt-1 flex min-h-4 justify-between text-[10px] text-text-muted">
          <span>
            {conversation.data.status === "streaming"
              ? t("dictionary:conversation.answering")
              : null}
          </span>
          {question.length >= COUNT_HINT_CHARS ? (
            <span className={tooLong ? "text-status-error-fg" : ""}>
              {t("dictionary:conversation.characterCount", {
                formattedCount: formatter.formatNumber(question.length),
                formattedMaximum: formatter.formatNumber(MAX_QUESTION_CHARS),
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
