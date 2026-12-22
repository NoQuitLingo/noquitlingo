import { useEffect, useState } from "react";
import {
  message as describeMessage,
  type LocaleFormatter,
  type MessageDescriptor,
  type MessageKey,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { continuePracticeSession, getPracticeDays } from "../../api/practice";
import type { PracticeDay, PracticeSession, PracticeStep } from "./types";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

interface PracticeHistoryTimelineProps {
  learningLanguage: string;
  onRestoreSession: (sessionId: number) => void;
  onContinueSession?: (session: PracticeSession) => Promise<void> | void;
}

const formatSessionTime = (
  value: string,
  formatter: LocaleFormatter,
  fallback: string,
) =>
  formatter.formatInstant(value, {
    hour: "numeric",
    minute: "2-digit",
  }) || fallback;

const findStep = (steps: PracticeStep[], type: string) =>
  steps.find((step) => step.step_type === type);

const getFeedbackPreview = (session: PracticeSession, fallback: string) => {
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
      fallback,
  );
};

const getFeedbackLabels = (session: PracticeSession) => {
  const labels = session.user_feedback.labels;
  return Array.isArray(labels) ? labels.map(String) : [];
};

const getRestoreLabelKey = (session: PracticeSession): MessageKey =>
  session.status === "completed"
    ? "learning:practice.history.continueConversation"
    : "learning:practice.history.resumeConversation";

const getDifficultyLabel = (
  difficulty: string | null | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string => {
  const keyByDifficulty: Partial<Record<string, MessageKey>> = {
    auto: "learning:practice.settings.difficulties.auto",
    easy: "learning:practice.settings.difficulties.easy",
    core: "learning:practice.settings.difficulties.core",
    stretch: "learning:practice.settings.difficulties.stretch",
  };
  const normalized = difficulty?.trim().toLowerCase() || "core";
  const key = keyByDifficulty[normalized];
  return key ? t(key) : difficulty?.trim() || t(keyByDifficulty.core!);
};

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
  learningLanguage,
  onRestoreSession,
  onContinueSession,
}: PracticeHistoryTimelineProps) {
  const { formatMessage, formatter, t } = useI18n();
  const [days, setDays] = useState<PracticeDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [continueError, setContinueError] = useState<MessageDescriptor | null>(
    null,
  );
  const [loadRetryKey, setLoadRetryKey] = useState(0);
  const [continuingSessionId, setContinuingSessionId] = useState<number | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getPracticeDays({ learningLanguage })
      .then((response) => {
        if (!cancelled) setDays(response.items || []);
      })
      .catch((err) => {
        const feedback = resolveWebActionFailure(
          err,
          {
            titleDescriptor: describeMessage(
              "learning:practice.errors.historyTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:practice.errors.historyMessage",
            ),
          },
          { operation: "practice.history.load" },
        );
        if (!cancelled) setError(feedback.messageDescriptor);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadRetryKey, learningLanguage]);

  const handleContinue = async (session: PracticeSession) => {
    setContinuingSessionId(session.id);
    setContinueError(null);
    try {
      if (onContinueSession) {
        await onContinueSession(session);
      } else {
        await continuePracticeSession(session.id, {
          learning_language: session.learning_language,
        });
      }
    } catch (err) {
      const feedback = resolveWebActionFailure(
        err,
        {
          titleDescriptor: describeMessage(
            "learning:practice.errors.continueTitle",
          ),
          messageDescriptor: describeMessage(
            "learning:practice.errors.historyContinueMessage",
          ),
        },
        { operation: "practice.session.continue" },
      );
      setContinueError(feedback.messageDescriptor);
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
              {t("learning:practice.history.eyebrow")}
            </p>
            <h2 className="mt-2 text-lg font-semibold text-text-primary">
              {t("learning:practice.history.title")}
            </h2>
          </div>
          <p className="max-w-md text-sm leading-6 text-text-secondary">
            {t("learning:practice.history.description")}
          </p>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary">
          {t("learning:practice.history.loading")}
        </div>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary"
        >
          <p>{formatMessage(error)}</p>
          <button
            type="button"
            onClick={() => setLoadRetryKey((value) => value + 1)}
            className="mt-3 rounded-lg border border-border px-3 py-2 font-semibold text-text-primary hover:bg-surface-raisedHover"
          >
            {t("learning:practice.actions.retry")}
          </button>
        </div>
      ) : null}
      {continueError ? (
        <p
          role="alert"
          className="rounded-2xl border border-status-error-fg/30 bg-status-error-fg/10 p-4 text-sm text-status-error-fg"
        >
          {formatMessage(continueError)}
        </p>
      ) : null}
      {!loading && !error && visibleDays.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary">
          {t("learning:practice.history.empty")}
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
                {t("learning:practice.history.dayMeta", {
                  date:
                    formatter.formatCalendarDate(day.local_date) ||
                    day.local_date,
                  count: day.session_count,
                  formattedCount: formatter.formatNumber(day.session_count),
                  duration: formatter.formatDuration(day.total_minutes * 60, {
                    maxUnits: 2,
                    unitDisplay: "narrow",
                  }),
                })}
              </p>
              <h2 className="mt-2 text-lg font-semibold text-text-primary">
                {day.daily_summary ||
                  t("learning:practice.history.dayFallback")}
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
              const feedbackPreview = getFeedbackPreview(
                session,
                t("learning:practice.history.feedbackFallback"),
              );
              const feedbackLabels = getFeedbackLabels(session);
              return (
                <div
                  key={session.id}
                  className="rounded-[1.5rem] border border-border bg-surface-canvas/70 p-4 transition-colors hover:border-action-primary-bg/40"
                >
                  <button
                    type="button"
                    onClick={() => onRestoreSession(session.id)}
                    className="block w-full cursor-pointer rounded-[1.25rem] text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-action-primary-bg/40"
                  >
                    <p className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                      {formatSessionTime(
                        session.started_at,
                        formatter,
                        t("learning:practice.history.sessionTimeFallback"),
                      )}{" "}
                      · {getDifficultyLabel(session.difficulty, t)}
                    </p>
                    <h3 className="mt-3 text-sm font-semibold text-text-primary">
                      {session.ai_recommended_goal ||
                        session.title ||
                        t("learning:practice.history.sessionTitleFallback")}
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
                      {t(getRestoreLabelKey(session))}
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
                      onClick={() => void handleContinue(session)}
                      disabled={continuingSessionId === session.id}
                      className="rounded-full border border-border bg-surface-card px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary disabled:opacity-60"
                    >
                      {continuingSessionId === session.id
                        ? t("learning:practice.history.starting")
                        : t("learning:practice.history.startFromThis")}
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
