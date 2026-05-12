import { useState } from "react";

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
  onDone?: () => void;
  onPracticeOneMore?: () => void;
  onContinueIdea?: () => void;
  onViewHistory?: () => void;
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
  onDone,
  onPracticeOneMore,
  onContinueIdea,
  onViewHistory,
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
  const stageLabel =
    stepperState === "waiting_user_output"
      ? "Write"
      : stepperState === "waiting_revision"
        ? "Fix"
        : "Done";
  const finalSentence = revision || feedback?.natural_version || userOutput;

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
    <section className="overflow-hidden rounded-[2rem] border border-border bg-bg-surface/95 shadow-sm">
      <div className="grid gap-0 lg:grid-cols-[9rem_minmax(0,1fr)]">
        <aside className="border-b border-border bg-bg-base/60 p-5 lg:border-b-0 lg:border-r">
          <p className="text-[11px] uppercase tracking-[0.24em] text-text-muted">
            Practice loop
          </p>
          <div className="mt-4 flex gap-2 lg:flex-col">
            {(["Write", "Fix", "Done"] as const).map((step) => {
              const active = step === stageLabel;
              return (
                <div
                  key={step}
                  className={`rounded-full border px-3 py-2 text-xs font-semibold transition-colors ${
                    active
                      ? "border-accent-primary bg-accent-primary text-text-inverse"
                      : "border-border bg-bg-elevated text-text-muted"
                  }`}
                >
                  {step}
                </div>
              );
            })}
          </div>
        </aside>

        <div className="p-5 md:p-6">
          <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
            {isRestoredReview ? "Saved sentence" : "Today's sentence"}
          </p>
          <h2 className="mt-2 text-2xl font-semibold text-text-primary">
            {stepperState === "completed_minimum"
              ? isRestoredReview
                ? "Review sentence"
                : "Done for today"
              : goal || "Write one sentence"}
          </h2>
          {whyThisTask ? (
            <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
              {whyThisTask}
            </p>
          ) : null}
          <div className="mt-4 rounded-[1.5rem] border border-border bg-bg-base/70 px-4 py-3">
            <p className="text-[11px] uppercase tracking-[0.2em] text-text-muted">
              Prompt
            </p>
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              {starterPrompt}
            </p>
          </div>
          {continuationContext ? (
            <div className="mt-4 rounded-[1.5rem] border border-border bg-bg-elevated p-4 shadow-sm">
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

          {stepperState !== "completed_minimum" ? (
            <div className="mt-5 flex flex-col gap-5">
              <label className="block text-sm font-medium text-text-secondary">
                Your sentence
                <textarea
                  value={userOutput}
                  onChange={(event) => setUserOutput(event.target.value)}
                  disabled={stepperState !== "waiting_user_output" || busy}
                  rows={5}
                  className="mt-2 min-h-[150px] w-full rounded-[1.5rem] border border-border bg-bg-elevated px-5 py-4 text-base leading-7 text-text-primary shadow-sm outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60 disabled:opacity-70"
                  placeholder="Write just one sentence."
                />
              </label>
              {stepperState === "waiting_user_output" ? (
                <button
                  type="button"
                  onClick={() => void handleFeedback()}
                  disabled={!userOutput.trim() || busy}
                  className="w-fit rounded-full bg-accent-primary px-5 py-2.5 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {busy ? "Getting feedback..." : "Fix one thing"}
                </button>
              ) : null}

              {feedback ? (
                <div className="rounded-[1.5rem] border border-border bg-bg-elevated p-4 shadow-sm">
                  <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
                    One thing to fix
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
              ) : null}

              {stepperState === "waiting_revision" ? (
                <>
                  <label className="block text-sm font-medium text-text-secondary">
                    Revise once
                    <textarea
                      value={revision}
                      onChange={(event) => setRevision(event.target.value)}
                      rows={5}
                      className="mt-2 min-h-[140px] w-full rounded-[1.5rem] border border-border bg-bg-elevated px-5 py-4 text-base leading-7 text-text-primary shadow-sm outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60"
                      placeholder={
                        feedback?.revision_prompt ||
                        "Rewrite your sentence with the fix."
                      }
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleComplete()}
                    disabled={!revision.trim() || busy}
                    className="w-fit rounded-full bg-accent-primary px-5 py-2.5 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {busy ? "Completing..." : "Finish for today"}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}

          {stepperState === "completed_minimum" ? (
            <div className="mt-5">
              <p className="text-sm leading-6 text-text-secondary">
                {isRestoredReview
                  ? "This is the sentence you saved. Continue the idea when you're ready."
                  : "You wrote one sentence and made it better."}
              </p>
              {finalSentence ? (
                <blockquote className="mt-4 rounded-[1.75rem] border border-border bg-bg-elevated px-5 py-5 text-xl leading-9 text-text-primary shadow-sm md:px-6 md:text-2xl md:leading-10">
                  {finalSentence}
                </blockquote>
              ) : null}
              <details
                className="mt-4 rounded-[1.5rem] border border-border bg-bg-base/70 p-4"
                open={isRestoredReview}
              >
                <summary className="cursor-pointer text-sm font-semibold text-text-primary">
                  See what changed
                </summary>
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  {userOutput ? (
                    <div className="rounded-2xl border border-border bg-bg-elevated p-4">
                      <p className="text-xs uppercase tracking-[0.2em] text-text-muted">
                        Original
                      </p>
                      <p className="mt-2 text-sm leading-6 text-text-secondary">
                        {userOutput}
                      </p>
                    </div>
                  ) : null}
                  {revision ? (
                    <div className="rounded-2xl border border-border bg-bg-elevated p-4">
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
                  <div className="mt-3 rounded-2xl border border-border bg-bg-elevated p-4">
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
              <div className="mt-4 flex flex-wrap gap-2">
                {isRestoredReview ? (
                  <>
                    {onContinueIdea ? (
                      <button
                        type="button"
                        onClick={onContinueIdea}
                        className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                      >
                        Continue this idea
                      </button>
                    ) : null}
                    {onViewHistory ? (
                      <button
                        type="button"
                        onClick={onViewHistory}
                        className="rounded-full border border-border bg-bg-base/80 px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
                      >
                        Back to past sentences
                      </button>
                    ) : null}
                  </>
                ) : (
                  <>
                    {onDone ? (
                      <button
                        type="button"
                        onClick={onDone}
                        className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                      >
                        Back to home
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
                        Past sentences
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          ) : null}

          {error ? (
            <p className="mt-3 text-sm text-semantic-danger">{error}</p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
