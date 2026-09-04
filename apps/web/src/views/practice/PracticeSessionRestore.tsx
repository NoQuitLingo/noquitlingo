import { useI18n } from "@lumoralingo/i18n/react";

import type { PracticeSession, PracticeStep } from "./types";

interface PracticeSessionRestoreProps {
  session: PracticeSession;
  onBackToHistory: () => void;
  onContinueVariation: (sessionId: number) => void;
}

const findStep = (steps: PracticeStep[], type: string) =>
  steps.find((step) => step.step_type === type);

const getFeedbackPreview = (session: PracticeSession, fallback: string) => {
  const feedback = findStep(session.steps, "ai_feedback");
  return String(
    feedback?.ai_response?.one_priority_fix ||
      feedback?.ai_response?.positive_note ||
      fallback,
  );
};

export default function PracticeSessionRestore({
  session,
  onBackToHistory,
  onContinueVariation,
}: PracticeSessionRestoreProps) {
  const { t } = useI18n();
  const task = findStep(session.steps, "task");
  const original = findStep(session.steps, "user_output");
  const revision = findStep(session.steps, "revision");

  return (
    <section className="rounded-[1.75rem] border border-border bg-surface-card/90 p-5 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        {t("learning:practice.restore.eyebrow")}
      </p>
      <h2 className="mt-2 text-xl font-semibold text-text-primary">
        {session.ai_recommended_goal ||
          session.title ||
          t("learning:practice.restore.sessionFallback")}
      </h2>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-border bg-surface-canvas/70 p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
            {t("learning:practice.restore.task")}
          </p>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            {task?.prompt ||
              session.ai_recommended_goal ||
              t("learning:practice.restore.taskFallback")}
          </p>
        </div>
        <div className="rounded-2xl border border-border bg-surface-canvas/70 p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
            {t("learning:practice.restore.feedback")}
          </p>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            {getFeedbackPreview(
              session,
              t("learning:practice.restore.feedbackFallback"),
            )}
          </p>
        </div>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-border bg-surface-canvas/70 p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
            {t("learning:practice.restore.original")}
          </p>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            {original?.user_input ||
              t("learning:practice.restore.originalFallback")}
          </p>
        </div>
        <div className="rounded-2xl border border-border bg-surface-raised p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
            {t("learning:practice.restore.revision")}
          </p>
          <p className="mt-2 text-sm leading-6 text-text-primary">
            {revision?.user_input ||
              t("learning:practice.restore.revisionFallback")}
          </p>
        </div>
      </div>
      {session.summary ? (
        <p className="mt-4 text-sm leading-6 text-text-secondary">
          {session.summary}
        </p>
      ) : null}
      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onContinueVariation(session.id)}
          className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
        >
          {t("learning:practice.restore.practiceAgain")}
        </button>
        <button
          type="button"
          onClick={onBackToHistory}
          className="rounded-full border border-border bg-surface-card px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary"
        >
          {t("learning:practice.restore.pastPractice")}
        </button>
      </div>
    </section>
  );
}
