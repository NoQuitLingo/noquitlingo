import { useEffect, useRef, useState } from "react";

import { recommendPracticeSession } from "../../api/practice";
import type {
  PracticeRecommendResponse,
  PracticeTodayResponse,
} from "./types";
import PracticeStepper from "./PracticeStepper";

interface PracticeTodayProps {
  today: PracticeTodayResponse | null;
  initialQuickAction?: string | null;
  onDone?: () => void;
  onShowHistory?: () => void;
}

const resolveTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export default function PracticeToday({
  today,
  initialQuickAction,
  onDone,
  onShowHistory,
}: PracticeTodayProps) {
  const [checkIn, setCheckIn] = useState("");
  const [recommendation, setRecommendation] =
    useState<PracticeRecommendResponse | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoStartedRef = useRef(false);

  const startPractice = async (quickAction?: string) => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      const response = await recommendPracticeSession({
        quick_action: quickAction,
        check_in: checkIn.trim() || undefined,
        timezone: today?.day.timezone || resolveTimezone(),
      });
      setRecommendation(response);
    } catch (err) {
      console.error("Failed to start practice", err);
      setError("Could not start practice. Try again in a moment.");
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    if (!initialQuickAction || autoStartedRef.current) return;
    autoStartedRef.current = true;
    const startInitialPractice = async () => {
      setStarting(true);
      setError(null);
      try {
        const response = await recommendPracticeSession({
          quick_action: initialQuickAction,
          check_in: checkIn.trim() || undefined,
          timezone: today?.day.timezone || resolveTimezone(),
        });
        setRecommendation(response);
      } catch (err) {
        console.error("Failed to start practice", err);
        setError("Could not start practice. Try again in a moment.");
      } finally {
        setStarting(false);
      }
    };
    void startInitialPractice();
  }, [checkIn, initialQuickAction, today?.day.timezone]);

  const activeSession = recommendation?.session || today?.active_session || null;
  const activeRecommendation = recommendation?.recommendation || null;
  const taskStep = activeSession?.steps.find((step) => step.step_type === "task");
  const savedWhyThisTask = taskStep?.ai_response?.["why_this_task"];
  const starterPrompt =
    activeRecommendation?.starter_prompt ||
    taskStep?.prompt ||
    "Write one sentence in English about something that happened today.";
  const practiceGoal =
    activeRecommendation?.goal ||
    activeSession?.ai_recommended_goal ||
    activeSession?.title ||
    "Write it once. Make it better once.";
  const whyThisTask =
    activeRecommendation?.why_this_task ||
    (typeof savedWhyThisTask === "string" ? savedWhyThisTask : null);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-5">
        {!activeSession ? (
          <section className="rounded-[2rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
            <p className="text-xs uppercase tracking-[0.28em] text-text-muted">
              One sentence is enough.
            </p>
            <h2 className="mt-2 text-xl font-semibold text-text-primary">
              Start with today.
            </h2>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-text-secondary">
              We&apos;ll pick the easiest useful prompt. You only need to write one
              sentence.
            </p>
              <button
                type="button"
                onClick={() => setShowContext((current) => !current)}
                className="mt-5 rounded-full border border-border bg-bg-base/70 px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
                aria-expanded={showContext}
              >
                Add context, if it helps
              </button>
              {showContext ? (
                <label className="mt-4 block text-sm font-medium text-text-secondary">
                  What should the prompt know?
                  <textarea
                    value={checkIn}
                    onChange={(event) => setCheckIn(event.target.value)}
                    rows={3}
                    className="mt-2 w-full rounded-2xl border border-border bg-bg-base/80 px-4 py-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60"
                    placeholder="I am tired today, but I can do one short sentence."
                  />
                </label>
              ) : null}
              <button
                type="button"
                onClick={() => void startPractice("one_minute")}
                disabled={starting}
                className="mt-5 rounded-full bg-accent-primary px-5 py-2 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
              >
                {starting ? "Starting..." : "Start today's sentence"}
              </button>
          </section>
        ) : null}

        {error ? (
          <p className="rounded-2xl border border-border bg-bg-surface p-4 text-sm text-semantic-danger">
            {error}
          </p>
        ) : null}

        {activeSession ? (
          <PracticeStepper
            key={activeSession.id}
            sessionId={activeSession.id}
            goal={practiceGoal}
            whyThisTask={whyThisTask}
            starterPrompt={starterPrompt}
            initialSteps={activeSession.steps}
            status={activeSession.status}
            onDone={onDone}
            onPracticeOneMore={() => void startPractice("one_minute")}
            onViewHistory={onShowHistory}
          />
        ) : null}
      </div>
    </div>
  );
}
