import { useEffect, useState } from "react";

import { continuePracticeSession, getPracticeDays } from "../../api/practice";
import type { PracticeDay, PracticeSession, PracticeStep } from "./types";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

interface PracticeHistoryTimelineProps {
  onRestoreSession: (sessionId: number) => void;
  onContinueSession?: (sessionId: number) => Promise<void> | void;
}

const formatSessionTime = (value: string) => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Practice session";
  return parsed.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
};

const findStep = (steps: PracticeStep[], type: string) =>
  steps.find((step) => step.step_type === type);

const getFeedbackPreview = (session: PracticeSession) => {
  const latestAssistant = [...session.steps]
    .reverse()
    .find((step) => step.step_type === "assistant_message");
  if (latestAssistant) {
    const message =
      latestAssistant.ai_response?.assistant_message || latestAssistant.prompt;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  const feedback = findStep(session.steps, "ai_feedback");
  return String(
    feedback?.ai_response?.one_priority_fix ||
      feedback?.ai_response?.positive_note ||
      session.summary ||
      "No feedback summary yet.",
  );
};

const getFeedbackLabels = (session: PracticeSession) => {
  const labels = session.user_feedback.labels;
  return Array.isArray(labels) ? labels.map(String) : [];
};

const getRestoreLabel = (session: PracticeSession) =>
  session.status === "completed"
    ? "Continue conversation"
    : "Resume conversation";

const hasWrittenSentence = (session: PracticeSession) =>
  session.steps.some(
    (step) =>
      (["user_output", "revision", "user_message"].includes(step.step_type) &&
        Boolean(step.user_input?.trim())) ||
      (["assistant_message", "ai_feedback"].includes(step.step_type) &&
        Object.keys(step.ai_response || {}).length > 0),
  );

const getLatestUserMessage = (session: PracticeSession) => {
  const step = [...session.steps]
    .reverse()
    .find(
      (item) =>
        ["user_message", "revision", "user_output"].includes(item.step_type) &&
        Boolean(item.user_input?.trim()),
    );
  return step?.user_input?.trim() || "";
};

export default function PracticeHistoryTimeline({
  onRestoreSession,
  onContinueSession,
}: PracticeHistoryTimelineProps) {
  const [days, setDays] = useState<PracticeDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [continueError, setContinueError] = useState<string | null>(null);
  const [loadRetryKey, setLoadRetryKey] = useState(0);
  const [continuingSessionId, setContinuingSessionId] = useState<number | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getPracticeDays()
      .then((response) => {
        if (!cancelled) setDays(response.items || []);
      })
      .catch((err) => {
        const feedback = resolveWebActionFailure(
          err,
          {
            title: "Practice history unavailable",
            message: "We couldn't load your practice history. Try again.",
          },
          { operation: "practice.history.load" },
        );
        if (!cancelled) setError(feedback.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadRetryKey]);

  const handleContinue = async (sessionId: number) => {
    setContinuingSessionId(sessionId);
    setContinueError(null);
    try {
      if (onContinueSession) {
        await onContinueSession(sessionId);
      } else {
        await continuePracticeSession(sessionId);
      }
    } catch (err) {
      const feedback = resolveWebActionFailure(
        err,
        {
          title: "Conversation not continued",
          message: "We couldn't continue that conversation. Try again.",
        },
        { operation: "practice.session.continue" },
      );
      setContinueError(feedback.message);
    } finally {
      setContinuingSessionId(null);
    }
  };

  const visibleDays = days
    .map((day) => {
      const sessions = day.sessions.filter(hasWrittenSentence);
      return { ...day, sessions, session_count: sessions.length };
    })
    .filter((day) => day.sessions.length > 0);

  return (
    <section className="flex flex-col gap-4">
      <div className="rounded-[1.75rem] border border-border bg-surface-card/90 p-4 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
              Practice history
            </p>
            <h2 className="mt-2 text-lg font-semibold text-text-primary">
              Conversations
            </h2>
          </div>
          <p className="max-w-md text-sm leading-6 text-text-secondary">
            Reopen a previous Practice conversation and keep talking in the same
            session.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary">
          Loading history...
        </div>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={() => setLoadRetryKey((value) => value + 1)}
            className="mt-3 rounded-lg border border-border px-3 py-2 font-semibold text-text-primary hover:bg-surface-raised"
          >
            Try again
          </button>
        </div>
      ) : null}
      {continueError ? (
        <p
          role="alert"
          className="rounded-2xl border border-status-error-fg/30 bg-status-error-fg/10 p-4 text-sm text-status-error-fg"
        >
          {continueError}
        </p>
      ) : null}
      {!loading && !error && visibleDays.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary">
          No practice history yet.
        </div>
      ) : null}

      {visibleDays.map((day) => (
        <article
          key={day.id}
          className="rounded-[1.75rem] border border-border bg-surface-card/90 p-4 shadow-sm"
        >
          <div className="flex flex-col gap-1 border-b border-border pb-4 md:flex-row md:items-end md:justify-between">
            <div>
              <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
                {day.local_date} · {day.session_count} conversations ·{" "}
                {day.total_minutes} min
              </p>
              <h2 className="mt-2 text-lg font-semibold text-text-primary">
                {day.daily_summary || "Practice day"}
              </h2>
              {day.daily_memory_summary ? (
                <p className="mt-1 text-sm text-text-secondary">
                  {day.daily_memory_summary}
                </p>
              ) : null}
            </div>
          </div>

          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            {day.sessions.map((session) => {
              const displaySentence = getLatestUserMessage(session);
              const feedbackPreview = getFeedbackPreview(session);
              const feedbackLabels = getFeedbackLabels(session);
              return (
                <div
                  key={session.id}
                  className="rounded-[1.5rem] border border-border bg-surface-canvas/70 p-4 transition-colors hover:border-action-primary-bg/40"
                >
                  <button
                    type="button"
                    onClick={() => onRestoreSession(session.id)}
                    className="block w-full cursor-pointer rounded-[1.25rem] text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-action-primary-bg/40"
                  >
                    <p className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                      {formatSessionTime(session.started_at)} ·{" "}
                      {session.difficulty || "core"}
                    </p>
                    <h3 className="mt-3 text-sm font-semibold text-text-primary">
                      {session.ai_recommended_goal ||
                        session.title ||
                        "Practice conversation"}
                    </h3>
                    {displaySentence ? (
                      <p className="mt-3 line-clamp-3 rounded-2xl bg-surface-raised px-4 py-3 text-base leading-7 text-text-primary">
                        {displaySentence}
                      </p>
                    ) : null}
                    <p className="mt-2 line-clamp-2 text-sm leading-6 text-text-secondary">
                      {feedbackPreview}
                    </p>
                    <p className="mt-3 text-xs font-semibold uppercase tracking-[0.18em] text-action-primary-bg">
                      {getRestoreLabel(session)}
                    </p>
                  </button>
                  {feedbackLabels.length > 0 ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {feedbackLabels.map((label) => (
                        <span
                          key={label}
                          className="rounded-full border border-border bg-surface-card px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-text-muted"
                        >
                          {label}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleContinue(session.id)}
                      disabled={continuingSessionId === session.id}
                      className="rounded-full border border-border bg-surface-card px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary disabled:opacity-60"
                    >
                      {continuingSessionId === session.id
                        ? "Starting..."
                        : "Start new from this"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </article>
      ))}
    </section>
  );
}
