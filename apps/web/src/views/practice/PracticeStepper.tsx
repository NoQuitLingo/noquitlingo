import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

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
  label: string;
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
  recommendation?: PracticeRecommendation | null,
): ConversationMessage[] => {
  const messages: ConversationMessage[] = [];
  const taskStep = session.steps.find((step) => step.step_type === "task");
  const opening = taskMessage(taskStep, recommendation);
  if (opening) {
    messages.push({
      key: taskStep ? `task-${taskStep.id}` : `session-${session.id}-opening`,
      role: "assistant",
      label: "Lumora",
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
          label: "You",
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
          label: "Lumora",
          content,
        });
      }
    }
  }

  if (messages.length === 0) {
    messages.push({
      key: `session-${session.id}-fallback`,
      role: "assistant",
      label: "Lumora",
      content:
        session.ai_recommended_goal ||
        session.title ||
        "Tell me what you want to say in English today. I will keep the loop focused and help with one useful next move.",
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
  const [currentSession, setCurrentSession] = useState(session);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const messages = useMemo(
    () => buildMessages(currentSession, recommendation),
    [currentSession, recommendation],
  );

  useEffect(() => {
    setCurrentSession(session);
  }, [session]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, busy]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = message.trim();
    if (!trimmed || busy) return;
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
          title: "Message not sent",
          message:
            "We couldn't send that message. Your draft was restored; try again.",
        },
        { operation: "practice.turn.send" },
      );
      setMessage(trimmed);
      setError(feedback.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-[2rem] border border-border bg-surface-card/95 shadow-sm">
      <div className="flex min-h-[680px] flex-col bg-surface-canvas/50">
        <div
          role="log"
          aria-label="Practice conversation"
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
                  {item.label}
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
                Lumora is reading the context and choosing the next move...
              </div>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-status-error-fg">
              {error}
            </p>
          ) : null}
          <div ref={endRef} />
        </div>

        <form
          aria-label="Practice conversation composer"
          onSubmit={handleSubmit}
          className="border-t border-border bg-surface-card/95 p-4 md:p-5"
        >
          <label
            className="sr-only"
            htmlFor={`practice-message-${currentSession.id}`}
          >
            Message
          </label>
          <div className="flex flex-col gap-3 rounded-[1.5rem] border border-border bg-surface-raised p-3 shadow-sm md:flex-row md:items-end">
            <textarea
              id={`practice-message-${currentSession.id}`}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              disabled={busy}
              rows={3}
              className="min-h-[86px] flex-1 resize-none rounded-[1.1rem] border border-transparent bg-surface-canvas/70 px-4 py-3 text-base leading-7 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-action-primary-bg/60 disabled:opacity-70"
              placeholder="Answer naturally, ask for help, or tell Lumora what you want to say."
            />
            <button
              type="submit"
              disabled={!message.trim() || busy}
              className="rounded-full bg-action-primary-bg px-5 py-3 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60 md:mb-1"
            >
              {busy ? "Sending..." : "Send"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
