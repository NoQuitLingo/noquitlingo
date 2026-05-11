import type { PracticeSession, PracticeStep } from "./types";

interface PracticeSessionRestoreProps {
  session: PracticeSession;
  onBackToHistory: () => void;
  onContinueVariation: (sessionId: number) => void;
}

const findStep = (steps: PracticeStep[], type: string) =>
  steps.find((step) => step.step_type === type);

const getFeedbackPreview = (session: PracticeSession) => {
  const feedback = findStep(session.steps, "ai_feedback");
  return String(
    feedback?.ai_response?.one_priority_fix ||
      feedback?.ai_response?.positive_note ||
      "No feedback summary yet.",
  );
};

export default function PracticeSessionRestore({
  session,
  onBackToHistory,
  onContinueVariation,
}: PracticeSessionRestoreProps) {
  const task = findStep(session.steps, "task");
  const original = findStep(session.steps, "user_output");
  const revision = findStep(session.steps, "revision");

  return (
    <section className="rounded-[1.75rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        Restored Scene
      </p>
      <h2 className="mt-2 text-xl font-semibold text-text-primary">
        {session.ai_recommended_goal || session.title || "Practice session"}
      </h2>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-border bg-bg-base/70 p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">Task</p>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            {task?.prompt || session.ai_recommended_goal || "No task prompt saved."}
          </p>
        </div>
        <div className="rounded-2xl border border-border bg-bg-base/70 p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
            Feedback
          </p>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            {getFeedbackPreview(session)}
          </p>
        </div>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-2xl border border-border bg-bg-base/70 p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
            Original
          </p>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            {original?.user_input || "No original output saved."}
          </p>
        </div>
        <div className="rounded-2xl border border-border bg-bg-elevated p-4">
          <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
            Revision
          </p>
          <p className="mt-2 text-sm leading-6 text-text-primary">
            {revision?.user_input || "No revision saved yet."}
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
          className="rounded-full border border-border bg-bg-base/80 px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
        >
          Continue this session
        </button>
        <button
          type="button"
          onClick={() => onContinueVariation(session.id)}
          className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
        >
          Practice another variation
        </button>
        <button
          type="button"
          onClick={onBackToHistory}
          className="rounded-full border border-border bg-bg-surface px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
        >
          Back to history
        </button>
      </div>
    </section>
  );
}
