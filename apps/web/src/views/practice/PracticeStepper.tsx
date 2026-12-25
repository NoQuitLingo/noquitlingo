import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { isLearningLanguage } from "@noquitlingo/language-core";
import { postPracticeTurn } from "../../api/practice";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import type {
  PracticeRecommendation,
  PracticeSession,
  PracticeStep,
  PracticeTurnResponse,
} from "./types";

interface PracticeStepperProps {
  session: PracticeSession;
  recommendation?: PracticeRecommendation | null;
  onSessionUpdated?: (session: PracticeSession) => void;
  submitTurn?: (
    sessionId: number,
    payload: { message: string },
  ) => Promise<PracticeTurnResponse>;
}

interface ConversationMessage {
  key: string;
  role: "assistant" | "user";
  content: string;
}

const asString = (value: unknown, fallback = "") =>
  typeof value === "string" ? value.trim() : fallback;

const joinParts = (parts: Array<string | null | undefined>) =>
  parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join("\n\n");

const feedbackMessage = (step: PracticeStep) => {
  const response = step.ai_response || {};
  return joinParts([
    asString(response.positive_note),
    asString(response.one_priority_fix),
    asString(response.natural_version),
    asString(response.revision_prompt),
  ]);
};

const assistantMessage = (step: PracticeStep) => {
  const response = step.ai_response || {};
  if (step.step_type === "assistant_message") {
    return asString(response.assistant_message) || asString(step.prompt);
  }
  if (step.step_type === "ai_feedback") return feedbackMessage(step);
  if (step.step_type === "summary") {
    return asString(response.session_summary) || asString(step.prompt);
  }
  return asString(step.prompt);
};

const taskMessage = (
  step: PracticeStep | undefined,
  recommendation?: PracticeRecommendation | null,
) => {
  const response = step?.ai_response || {};
  return joinParts([
    recommendation?.why_this_task || asString(response.why_this_task),
    recommendation?.starter_prompt ||
      asString(response.starter_prompt) ||
      step?.prompt,
  ]);
};

const buildMessages = (
  session: PracticeSession,
  recommendation: PracticeRecommendation | null | undefined,
  fallbackMessage: string,
): ConversationMessage[] => {
  const messages: ConversationMessage[] = [];
  const taskStep = session.steps.find((step) => step.step_type === "task");
  const opening = taskMessage(taskStep, recommendation);
  if (opening) {
    messages.push({
      key: taskStep ? `task-${taskStep.id}` : `session-${session.id}-opening`,
      role: "assistant",
      content: opening,
    });
  }

  for (const step of session.steps) {
    if (step.step_type === "task") continue;
    if (["user_message", "user_output", "revision"].includes(step.step_type)) {
      const content = asString(step.user_input);
      if (content) {
        messages.push({
          key: `user-${step.id}`,
          role: "user",
          content,
        });
      }
      continue;
    }
    if (
      ["assistant_message", "ai_feedback", "summary"].includes(step.step_type)
    ) {
      const content = assistantMessage(step);
      if (content) {
        messages.push({
          key: `assistant-${step.id}`,
          role: "assistant",
          content,
        });
      }
    }
  }

  if (messages.length === 0) {
    messages.push({
      key: `session-${session.id}-fallback`,
      role: "assistant",
      content: session.ai_recommended_goal || session.title || fallbackMessage,
    });
  }
  return messages;
};

const renderMessageText = (content: string) =>
  content.split(/\n{2,}/).map((paragraph, index) => (
    <p key={`${paragraph}-${index}`} className={index > 0 ? "mt-3" : undefined}>
      {paragraph}
    </p>
  ));

export default function PracticeStepper({
  session,
  recommendation,
  onSessionUpdated,
  submitTurn = postPracticeTurn,
}: PracticeStepperProps) {
  const { formatMessage, locale, t } = useI18n();
  const [currentSession, setCurrentSession] = useState(session);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const messages = useMemo(
    () =>
      buildMessages(
        currentSession,
        recommendation,
        t("learning:practice.conversation.fallback"),
      ),
    [currentSession, locale, recommendation, t],
  );

  useEffect(() => {
    setCurrentSession(session);
  }, [session]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, busy]);

  const canSubmit =
    !busy && isLearningLanguage(currentSession.learning_language);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = message.trim();
    if (!trimmed || !canSubmit) return;
    setMessage("");
    setBusy(true);
    setError(null);
    try {
      const response = await submitTurn(currentSession.id, {
        message: trimmed,
      });
      setCurrentSession(response.session);
      onSessionUpdated?.(response.session);
    } catch (err) {
      const feedback = resolveWebActionFailure(
        err,
        {
          titleDescriptor: describeMessage(
            "learning:practice.errors.messageTitle",
          ),
          messageDescriptor: describeMessage(
            "learning:practice.errors.messageMessage",
          ),
        },
        { operation: "practice.turn.send" },
      );
      setMessage(trimmed);
      setError(feedback.messageDescriptor);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-[2rem] border border-border bg-surface-card/95 shadow-sm">
      <div className="flex min-h-[680px] flex-col bg-surface-canvas/50">
        <div
          role="log"
          aria-label={t("learning:practice.conversation.a11y")}
          aria-live="polite"
          className="flex flex-1 flex-col gap-5 overflow-y-auto p-5 md:p-6"
        >
          {messages.map((item) => (
            <div
              key={item.key}
              className={`flex items-start gap-3 ${
                item.role === "user" ? "justify-end" : "justify-start"
              }`}
            >
              {item.role === "assistant" ? (
                <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-sm font-semibold text-action-primary-bg">
                  L
                </div>
              ) : null}
              <div
                className={`max-w-[min(42rem,85%)] rounded-[1.5rem] px-4 py-3 text-sm leading-6 shadow-sm md:text-base md:leading-7 ${
                  item.role === "user"
                    ? "rounded-tr-md bg-action-primary-bg text-text-inverse"
                    : "rounded-tl-md border border-border bg-surface-raised text-text-primary"
                }`}
              >
                <p
                  className={`mb-1 text-[11px] font-semibold uppercase tracking-[0.18em] ${
                    item.role === "user"
                      ? "text-text-inverse/75"
                      : "text-text-muted"
                  }`}
                >
                  {t(
                    item.role === "user"
                      ? "learning:practice.conversation.you"
                      : "learning:practice.conversation.noQuitLingo",
                  )}
                </p>
                {renderMessageText(item.content)}
              </div>
            </div>
          ))}
          {busy ? (
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-sm font-semibold text-action-primary-bg">
                L
              </div>
              <div className="rounded-[1.5rem] rounded-tl-md border border-border bg-surface-raised px-4 py-3 text-sm text-text-secondary shadow-sm">
                {t("learning:practice.conversation.thinking")}
              </div>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-status-error-fg">
              {formatMessage(error)}
            </p>
          ) : null}
          <div ref={endRef} />
        </div>

        <form
          aria-label={t("learning:practice.conversation.composerA11y")}
          onSubmit={handleSubmit}
          className="border-t border-border bg-surface-card/95 p-4 md:p-5"
        >
          <label
            className="sr-only"
            htmlFor={`practice-message-${currentSession.id}`}
          >
            {t("learning:practice.conversation.messageLabel")}
          </label>
          <div className="flex flex-col gap-3 rounded-[1.5rem] border border-border bg-surface-raised p-3 shadow-sm md:flex-row md:items-end">
            <textarea
              id={`practice-message-${currentSession.id}`}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              disabled={!canSubmit}
              rows={3}
              className="min-h-[86px] flex-1 resize-none rounded-[1.1rem] border border-transparent bg-surface-canvas/70 px-4 py-3 text-base leading-7 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-action-primary-bg/60 disabled:opacity-70"
              placeholder={t("learning:practice.conversation.placeholder")}
            />
            <button
              type="submit"
              disabled={!message.trim() || !canSubmit}
              className="rounded-full bg-action-primary-bg px-5 py-3 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60 md:mb-1"
            >
              {t(
                busy
                  ? "learning:practice.conversation.sending"
                  : "learning:practice.conversation.send",
              )}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
