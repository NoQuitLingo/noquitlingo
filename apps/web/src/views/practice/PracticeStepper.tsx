import { useState, type FormEvent } from "react";

import {
  appendPracticeStep,
  completePracticeSession,
  requestPracticeAIFeedback,
} from "../../api/practice";
import type {
  PracticeAIFeedback,
  PracticeContinuationContext,
  PracticeSession,
  PracticeStep,
} from "./types";

interface PracticeStepperProps {
  sessionId: number;
  starterPrompt: string;
  goal?: string | null;
  whyThisTask?: string | null;
  initialSteps?: PracticeStep[];
  status?: PracticeSession["status"];
  mode?: "today" | "restored";
  continuationContext?: PracticeContinuationContext | null;
  onPracticeOneMore?: () => Promise<void> | void;
  onContinueIdea?: () => void;
}

type StepperState =
  | "waiting_user_output"
  | "waiting_revision"
  | "completed_minimum";

const findStep = (steps: PracticeStep[], type: string) =>
  steps.find((step) => step.step_type === type);

const asString = (value: unknown, fallback = "") =>
  typeof value === "string" ? value : fallback;

const asSuggestedMemoryCandidates = (value: unknown) =>
  Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];

const toSavedFeedback = (
  step: PracticeStep | undefined,
): PracticeAIFeedback | null => {
  if (!step) return null;
  const response = step.ai_response || {};
  return {
    positive_note: asString(response.positive_note, "You made a clear attempt."),
    one_priority_fix: asString(response.one_priority_fix),
    natural_version: asString(response.natural_version),
    revision_prompt: asString(response.revision_prompt, "Rewrite it once."),
    optional_deep_dive: asString(response.optional_deep_dive) || null,
    suggested_memory_candidates: asSuggestedMemoryCandidates(
      response.suggested_memory_candidates,
    ),
  };
};

const resolveInitialState = ({
  status,
  savedFeedback,
  savedRevision,
}: {
  status?: PracticeSession["status"];
  savedFeedback: PracticeAIFeedback | null;
  savedRevision?: string | null;
}): StepperState => {
  if (status === "completed" || savedRevision?.trim()) return "completed_minimum";
  if (savedFeedback) return "waiting_revision";
  return "waiting_user_output";
};

export default function PracticeStepper({
  sessionId,
  starterPrompt,
  goal,
  whyThisTask,
  initialSteps = [],
  status,
  mode = "today",
  continuationContext,
  onPracticeOneMore,
  onContinueIdea,
}: PracticeStepperProps) {
  const savedUserOutput = findStep(initialSteps, "user_output")?.user_input || "";
  const savedRevision = findStep(initialSteps, "revision")?.user_input || "";
  const savedFeedback = toSavedFeedback(findStep(initialSteps, "ai_feedback"));
  const [stepperState, setStepperState] = useState<StepperState>(() =>
    resolveInitialState({ status, savedFeedback, savedRevision }),
  );
  const [userOutput, setUserOutput] = useState(savedUserOutput);
  const [revision, setRevision] = useState(savedRevision);
  const [feedback, setFeedback] = useState<PracticeAIFeedback | null>(savedFeedback);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRestoredReview = mode === "restored";
  const finalSentence = revision || feedback?.natural_version || userOutput;
  const composerValue = stepperState === "waiting_revision" ? revision : userOutput;
  const composerDisabled = stepperState === "completed_minimum" || busy;
  const composerHint =
    stepperState === "waiting_revision"
      ? feedback?.revision_prompt || "Try the fix in one revised sentence."
      : "Write just one sentence.";
  const sendLabel =
    stepperState === "waiting_revision"
      ? busy
        ? "Saving..."
        : "Send revision"
      : busy
        ? "Getting feedback..."
        : "Send for feedback";

  const setComposerValue = (value: string) => {
    if (stepperState === "waiting_revision") {
      setRevision(value);
      return;
    }
    setUserOutput(value);
  };

  const handleComposerSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stepperState === "waiting_revision") {
      void handleComplete();
      return;
    }
    void handleFeedback();
  };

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
      if (onPracticeOneMore && !isRestoredReview) {
        await onPracticeOneMore();
        return;
      }
      setStepperState("completed_minimum");
    } catch (err) {
      console.error("Failed to complete practice", err);
      setError("Could not complete practice yet. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-[2rem] border border-border bg-bg-surface/95 shadow-sm">
      <div className="flex min-h-[620px] flex-col bg-bg-base/50">
        <div
          role="log"
          aria-label="Practice conversation"
          aria-live="polite"
          className="flex flex-1 flex-col gap-5 overflow-y-auto p-5 md:p-6"
        >
          <div className="flex items-start gap-3">
            <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-sm font-semibold text-accent-primary">
              L
            </div>
            <div className="min-w-0 flex-1 rounded-[1.5rem] rounded-tl-md border border-border bg-bg-elevated px-4 py-4 shadow-sm">
              <p className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                {isRestoredReview ? "Saved sentence" : "Practice coach"}
              </p>
              <h2 className="mt-2 text-2xl font-semibold text-text-primary">
                {stepperState === "completed_minimum"
                  ? isRestoredReview
                    ? "Review sentence"
                    : "Revision saved"
                  : goal || "Write one sentence"}
              </h2>
              {whyThisTask ? (
                <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
                  {whyThisTask}
                </p>
              ) : null}
              <div className="mt-4 rounded-[1.25rem] border border-border bg-bg-base/70 px-4 py-3">
                <p className="text-[11px] uppercase tracking-[0.2em] text-text-muted">
                  Try this
                </p>
                <p className="mt-2 text-sm leading-6 text-text-primary">
                  {starterPrompt}
                </p>
              </div>
            </div>
          </div>

          {continuationContext ? (
            <div className="rounded-[1.5rem] border border-border bg-bg-elevated p-4 shadow-sm">
              <div className="flex flex-col gap-1 md:flex-row md:items-end md:justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                    Continuing from last sentence
                  </p>
                  {continuationContext.goal ? (
                    <p className="mt-1 text-sm font-semibold text-text-primary">
                      {continuationContext.goal}
                    </p>
                  ) : null}
                </div>
                <p className="text-xs text-text-muted">
                  Keep the last context visible while you write.
                </p>
              </div>
              <div className="mt-4 grid gap-3 md:grid-cols-3">
                {continuationContext.context ? (
                  <div className="rounded-2xl border border-border bg-bg-base/70 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      {continuationContext.contextLabel || "Last context"}
                    </p>
                    <p className="mt-2 text-sm leading-6 text-text-secondary">
                      {continuationContext.context}
                    </p>
                  </div>
                ) : null}
                {continuationContext.sentence ? (
                  <div className="rounded-2xl border border-border bg-bg-base/70 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      Last sentence
                    </p>
                    <p className="mt-2 text-sm leading-6 text-text-primary">
                      {continuationContext.sentence}
                    </p>
                  </div>
                ) : null}
                {continuationContext.feedback ? (
                  <div className="rounded-2xl border border-border bg-bg-base/70 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      Last feedback
                    </p>
                    <p className="mt-2 text-sm leading-6 text-text-secondary">
                      {continuationContext.feedback}
                    </p>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {feedback && userOutput ? (
            <div className="flex justify-end">
              <div className="max-w-2xl rounded-[1.5rem] bg-accent-primary px-4 py-3 text-sm leading-6 text-text-inverse shadow-sm">
                {userOutput}
              </div>
            </div>
          ) : null}

          {feedback ? (
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-sm font-semibold text-accent-primary">
                L
              </div>
              <div className="min-w-0 flex-1 rounded-[1.5rem] rounded-tl-md border border-border bg-bg-elevated p-4 shadow-sm">
                <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
                  One useful fix
                </p>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      Good
                    </p>
                    <p className="mt-1 text-sm leading-6 text-text-primary">
                      {feedback.positive_note}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      Fix
                    </p>
                    <p className="mt-1 text-sm leading-6 text-text-secondary">
                      {feedback.one_priority_fix}
                    </p>
                  </div>
                  <div className="rounded-2xl bg-bg-base/70 px-3 py-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      Better
                    </p>
                    <p className="mt-1 text-sm leading-6 text-text-primary">
                      {feedback.natural_version}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {stepperState === "completed_minimum" ? (
            <div className="rounded-[1.5rem] border border-border bg-bg-base/70 p-4">
              <p className="text-sm leading-6 text-text-secondary">
                {isRestoredReview
                  ? "This is the sentence you saved. Continue the idea when you're ready."
                  : "Revision saved. You can keep writing from the next prompt."}
              </p>
              {finalSentence ? (
                <blockquote className="mt-4 rounded-[1.75rem] border border-border bg-bg-elevated px-5 py-5 text-xl leading-9 text-text-primary shadow-sm md:px-6 md:text-2xl md:leading-10">
                  {finalSentence}
                </blockquote>
              ) : null}
              <details
                className="mt-4 rounded-[1.5rem] border border-border bg-bg-elevated p-4"
                open={isRestoredReview}
              >
                <summary className="cursor-pointer text-sm font-semibold text-text-primary">
                  See what changed
                </summary>
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  {userOutput ? (
                    <div className="rounded-2xl border border-border bg-bg-base/70 p-4">
                      <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
                        Original
                      </p>
                      <p className="mt-2 text-sm leading-6 text-text-secondary">
                        {userOutput}
                      </p>
                    </div>
                  ) : null}
                  {revision ? (
                    <div className="rounded-2xl border border-border bg-bg-base/70 p-4">
                      <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
                        Revision
                      </p>
                      <p className="mt-2 text-sm leading-6 text-text-primary">
                        {revision}
                      </p>
                    </div>
                  ) : null}
                </div>
                {feedback ? (
                  <div className="mt-3 rounded-2xl border border-border bg-bg-base/70 p-4">
                    <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
                      Feedback
                    </p>
                    {feedback.positive_note ? (
                      <p className="mt-2 text-sm font-semibold text-text-primary">
                        {feedback.positive_note}
                      </p>
                    ) : null}
                    {feedback.one_priority_fix ? (
                      <p className="mt-2 text-sm leading-6 text-text-secondary">
                        {feedback.one_priority_fix}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </details>
              {isRestoredReview && onContinueIdea ? (
                <button
                  type="button"
                  onClick={onContinueIdea}
                  className="mt-4 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                >
                  Continue this idea
                </button>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <p className="text-sm text-semantic-danger">{error}</p>
          ) : null}
        </div>

        {stepperState !== "completed_minimum" ? (
          <form
            aria-label="Practice message composer"
            onSubmit={handleComposerSubmit}
            className="border-t border-border bg-bg-surface/95 p-4 md:p-5"
          >
            <label className="sr-only" htmlFor={`practice-message-${sessionId}`}>
              Message
            </label>
            <div className="flex flex-col gap-3 rounded-[1.5rem] border border-border bg-bg-elevated p-3 shadow-sm md:flex-row md:items-end">
              <textarea
                id={`practice-message-${sessionId}`}
                value={composerValue}
                onChange={(event) => setComposerValue(event.target.value)}
                disabled={composerDisabled}
                rows={3}
                className="min-h-[86px] flex-1 resize-none rounded-[1.1rem] border border-transparent bg-bg-base/70 px-4 py-3 text-base leading-7 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60 disabled:opacity-70"
                placeholder={composerHint}
              />
              <button
                type="submit"
                disabled={!composerValue.trim() || composerDisabled}
                className="rounded-full bg-accent-primary px-5 py-3 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60 md:mb-1"
              >
                {sendLabel}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </section>
  );
}
