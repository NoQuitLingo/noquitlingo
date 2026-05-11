import { useState } from "react";

import {
  appendPracticeStep,
  completePracticeSession,
  requestPracticeAIFeedback,
} from "../../api/practice";
import type { PracticeAIFeedback } from "./types";

interface PracticeStepperProps {
  sessionId: number;
  starterPrompt: string;
  goal?: string | null;
  whyThisTask?: string | null;
  onDone?: () => void;
  onPracticeOneMore?: () => void;
  onViewHistory?: () => void;
}

type StepperState =
  | "waiting_user_output"
  | "waiting_revision"
  | "completed_minimum";

export default function PracticeStepper({
  sessionId,
  starterPrompt,
  goal,
  whyThisTask,
  onDone,
  onPracticeOneMore,
  onViewHistory,
}: PracticeStepperProps) {
  const [stepperState, setStepperState] =
    useState<StepperState>("waiting_user_output");
  const [userOutput, setUserOutput] = useState("");
  const [revision, setRevision] = useState("");
  const [feedback, setFeedback] = useState<PracticeAIFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFeedback = async () => {
    if (!userOutput.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await requestPracticeAIFeedback(sessionId, {
        user_input: userOutput.trim(),
        prompt: starterPrompt,
      });
      setFeedback(response);
      setStepperState("waiting_revision");
    } catch (err) {
      console.error("Failed to request practice feedback", err);
      setError("Could not get feedback. Your sentence is still saved locally here.");
    } finally {
      setBusy(false);
    }
  };

  const handleComplete = async () => {
    if (!revision.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await appendPracticeStep(sessionId, {
        step_type: "revision",
        prompt: feedback?.revision_prompt || starterPrompt,
        user_input: revision.trim(),
      });
      await completePracticeSession(sessionId);
      setStepperState("completed_minimum");
    } catch (err) {
      console.error("Failed to complete practice", err);
      setError("Could not complete practice yet. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-[1.75rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
      <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
        Today&apos;s sentence
      </p>
      <h2 className="mt-2 text-xl font-semibold text-text-primary">
        {goal || "Write it once. Make it better once."}
      </h2>
      {whyThisTask ? (
        <p className="mt-2 text-sm leading-6 text-text-secondary">
          {whyThisTask}
        </p>
      ) : null}
      <p className="mt-3 rounded-2xl border border-border bg-bg-base/70 px-4 py-3 text-sm leading-6 text-text-secondary">
        {starterPrompt}
      </p>

      {stepperState !== "completed_minimum" ? (
        <div className="mt-5 flex flex-col gap-4">
          <label className="block text-sm font-medium text-text-secondary">
            Your sentence
            <textarea
              value={userOutput}
              onChange={(event) => setUserOutput(event.target.value)}
              disabled={stepperState !== "waiting_user_output" || busy}
              rows={4}
              className="mt-2 w-full rounded-2xl border border-border bg-bg-base/80 px-4 py-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60 disabled:opacity-70"
              placeholder="I am tired today because I slept late."
            />
          </label>
          {stepperState === "waiting_user_output" ? (
            <button
              type="button"
              onClick={() => void handleFeedback()}
              disabled={!userOutput.trim() || busy}
              className="w-fit rounded-full bg-accent-primary px-5 py-2 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? "Getting feedback..." : "Fix one thing"}
            </button>
          ) : null}

          {feedback ? (
            <div className="rounded-2xl border border-border bg-bg-elevated p-4">
              <p className="text-sm font-semibold text-text-primary">
                {feedback.positive_note}
              </p>
              <p className="mt-2 text-sm leading-6 text-text-secondary">
                {feedback.one_priority_fix}
              </p>
              <p className="mt-3 rounded-xl bg-bg-base/70 px-3 py-2 text-sm leading-6 text-text-primary">
                {feedback.natural_version}
              </p>
            </div>
          ) : null}

          {stepperState === "waiting_revision" ? (
            <>
              <label className="block text-sm font-medium text-text-secondary">
                Revise once
                <textarea
                  value={revision}
                  onChange={(event) => setRevision(event.target.value)}
                  rows={4}
                  className="mt-2 w-full rounded-2xl border border-border bg-bg-base/80 px-4 py-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60"
                  placeholder={feedback?.revision_prompt || "Rewrite it once."}
                />
              </label>
              <button
                type="button"
                onClick={() => void handleComplete()}
                disabled={!revision.trim() || busy}
                className="w-fit rounded-full bg-accent-primary px-5 py-2 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy ? "Completing..." : "Finish for today"}
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {stepperState === "completed_minimum" ? (
        <div className="mt-5 rounded-2xl border border-accent-primary/30 bg-bg-elevated p-4">
          <h3 className="text-lg font-semibold text-text-primary">
            Done. This counts.
          </h3>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            You finished the useful loop: write once, fix one thing, revise once.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {onDone ? (
              <button
                type="button"
                onClick={onDone}
                className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
              >
                Done for today
              </button>
            ) : null}
            {onPracticeOneMore ? (
              <button
                type="button"
                onClick={onPracticeOneMore}
                className="rounded-full border border-border bg-bg-base/80 px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
              >
                Practice one more
              </button>
            ) : null}
            {onViewHistory ? (
              <button
                type="button"
                onClick={onViewHistory}
                className="rounded-full border border-border bg-bg-base/80 px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
              >
                Past practice
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="mt-3 text-sm text-semantic-danger">{error}</p>
      ) : null}
    </section>
  );
}
