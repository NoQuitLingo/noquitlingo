import { useEffect, useRef, useState } from "react";

import { recommendPracticeSession } from "../../api/practice";
import type {
  PracticeRecommendResponse,
  PracticeTodayResponse,
} from "./types";
import PracticeCoachPanel from "./PracticeCoachPanel";
import PracticeStepper from "./PracticeStepper";

interface PracticeTodayProps {
  today: PracticeTodayResponse | null;
  initialQuickAction?: string | null;
}

const QUICK_ACTIONS = [
  { id: "one_minute", label: "1 minute start" },
  { id: "ai_choose", label: "AI choose for me" },
  { id: "today_sentence", label: "Write one sentence about today" },
  { id: "practice_sentence", label: "Practice a sentence" },
  { id: "nearby", label: "Describe something nearby" },
];

const resolveTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export default function PracticeToday({
  today,
  initialQuickAction,
}: PracticeTodayProps) {
  const [checkIn, setCheckIn] = useState("");
  const [recommendation, setRecommendation] =
    useState<PracticeRecommendResponse | null>(null);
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
  const starterPrompt =
    activeRecommendation?.starter_prompt ||
    activeSession?.steps.find((step) => step.step_type === "task")?.prompt ||
    "Write one sentence in English about something that happened today.";

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-5">
        <section className="rounded-[2rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
          <p className="text-xs uppercase tracking-[0.28em] text-text-muted">
            Soft Start
          </p>
          <h2 className="mt-2 text-xl font-semibold text-text-primary">
            Choose a gentle start.
          </h2>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-text-secondary">
            You can write one sentence about today, tell me what you want to
            practice, describe something near you, or ask me to choose the
            easiest task.
          </p>
          {!activeSession ? (
            <>
              <label className="mt-5 block text-sm font-medium text-text-secondary">
                Optional check-in
                <textarea
                  value={checkIn}
                  onChange={(event) => setCheckIn(event.target.value)}
                  rows={3}
                  className="mt-2 w-full rounded-2xl border border-border bg-bg-base/80 px-4 py-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60"
                  placeholder="I am tired today, but I can do one short sentence."
                />
              </label>
              <div className="mt-4 flex flex-wrap gap-2">
                {QUICK_ACTIONS.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    onClick={() => void startPractice(action.id)}
                    disabled={starting}
                    className="rounded-full border border-border bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-primary shadow-sm transition-colors hover:border-accent-primary/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {error ? (
            <p className="mt-3 text-sm text-semantic-danger">{error}</p>
          ) : null}
        </section>

        {activeRecommendation ? (
          <section className="rounded-[1.75rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
            <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
              Recommended Task
            </p>
            <h2 className="mt-2 text-xl font-semibold text-text-primary">
              {activeRecommendation.goal}
            </h2>
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              {activeRecommendation.why_this_task}
            </p>
          </section>
        ) : null}

        {activeSession ? (
          <PracticeStepper
            sessionId={activeSession.id}
            starterPrompt={starterPrompt}
          />
        ) : null}
      </div>

      <PracticeCoachPanel />
    </div>
  );
}
