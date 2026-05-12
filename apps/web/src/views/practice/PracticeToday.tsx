import { useEffect, useRef, useState } from "react";

import { recommendPracticeSession } from "../../api/practice";
import type {
  PracticeContinuationContext,
  PracticeRecommendResponse,
  PracticeSession,
  PracticeStep,
  PracticeTodayResponse,
} from "./types";
import PracticeStepper from "./PracticeStepper";

interface PracticeTodayProps {
  today: PracticeTodayResponse | null;
  activePractice?: PracticeRecommendResponse | null;
  initialQuickAction?: string | null;
  restoredSessionId?: number | null;
  onDone?: () => void;
  onShowHistory?: () => void;
  onContinueSession?: (sessionId: number) => void;
  onSessionStarted?: (response: PracticeRecommendResponse) => void;
}

const resolveTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getString = (record: Record<string, unknown> | null, key: string) => {
  const value = record?.[key];
  return typeof value === "string" ? value.trim() : "";
};

const getSourceSteps = (sourceSession: Record<string, unknown>) =>
  Array.isArray(sourceSession.steps)
    ? (sourceSession.steps.filter(isRecord) as unknown as PracticeStep[])
    : [];

const findStep = (steps: PracticeStep[], type: string) =>
  steps.find((step) => step.step_type === type);

const getResponseString = (step: PracticeStep | undefined, key: string) =>
  isRecord(step?.ai_response) ? getString(step.ai_response, key) : "";

const buildContinuationContext = (
  session: PracticeSession | null,
): PracticeContinuationContext | null => {
  const sourceSession = session?.context_snapshot.source_session;
  if (!isRecord(sourceSession)) return null;

  const sourceContext = sourceSession.context_snapshot;
  const request = isRecord(sourceContext) && isRecord(sourceContext.request)
    ? sourceContext.request
    : null;
  const steps = getSourceSteps(sourceSession);
  const taskStep = findStep(steps, "task");
  const originalStep = findStep(steps, "user_output");
  const feedbackStep = findStep(steps, "ai_feedback");
  const revisionStep = findStep(steps, "revision");
  const checkIn = getString(request, "check_in");
  const prompt = taskStep?.prompt?.trim() || "";
  const context = checkIn || prompt;
  const sentence =
    revisionStep?.user_input?.trim() ||
    getResponseString(feedbackStep, "natural_version") ||
    originalStep?.user_input?.trim() ||
    "";
  const feedback =
    getResponseString(feedbackStep, "one_priority_fix") ||
    getResponseString(feedbackStep, "positive_note");
  const goal =
    getString(sourceSession, "ai_recommended_goal") ||
    getString(sourceSession, "title");

  if (!context && !sentence && !feedback && !goal) return null;
  return {
    context,
    contextLabel: checkIn ? "Last context" : "Last prompt",
    sentence,
    feedback,
    goal,
  };
};

export default function PracticeToday({
  today,
  activePractice,
  initialQuickAction,
  restoredSessionId,
  onDone,
  onShowHistory,
  onContinueSession,
  onSessionStarted,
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
      onSessionStarted?.(response);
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
        onSessionStarted?.(response);
      } catch (err) {
        console.error("Failed to start practice", err);
        setError("Could not start practice. Try again in a moment.");
      } finally {
        setStarting(false);
      }
    };
    void startInitialPractice();
  }, [checkIn, initialQuickAction, onSessionStarted, today?.day.timezone]);

  const activeSession =
    recommendation?.session || activePractice?.session || today?.active_session || null;
  const activeRecommendation =
    recommendation?.recommendation || activePractice?.recommendation || null;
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
  const isRestoredSession =
    Boolean(restoredSessionId) && activeSession?.id === restoredSessionId;
  const continuationContext = buildContinuationContext(activeSession);
  const continueCurrentIdea = () => {
    if (activeSession && onContinueSession) {
      onContinueSession(activeSession.id);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-5">
        {!activeSession ? (
          <section className="rounded-[2rem] border border-border bg-bg-surface/95 p-5 shadow-sm md:p-6">
            <div className="max-w-2xl">
              <p className="text-xs uppercase tracking-[0.28em] text-text-muted">
                Today&apos;s sentence
              </p>
              <h2 className="mt-2 text-3xl font-semibold text-text-primary md:text-4xl">
                One sentence. One useful fix.
              </h2>
              <p className="mt-3 text-sm leading-6 text-text-secondary md:text-base md:leading-7">
                Write once. Fix one thing. Leave with a better sentence.
              </p>
            </div>
              <button
                type="button"
                onClick={() => setShowContext((current) => !current)}
                className="mt-6 rounded-full border border-border bg-bg-base/70 px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
                aria-expanded={showContext}
              >
                Tailor the prompt
              </button>
              {showContext ? (
                <label className="mt-4 block text-sm font-medium text-text-secondary">
                  Optional context
                  <textarea
                    value={checkIn}
                    onChange={(event) => setCheckIn(event.target.value)}
                    rows={3}
                    className="mt-2 w-full rounded-2xl border border-border bg-bg-base/80 px-4 py-3 text-sm text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-accent-primary/60"
                    placeholder="Work, travel, emails, anything on your mind."
                  />
                </label>
              ) : null}
              <button
                type="button"
                onClick={() => void startPractice("one_minute")}
                disabled={starting}
                className="mt-5 rounded-full bg-accent-primary px-5 py-2.5 text-sm font-semibold text-text-inverse shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
              >
                {starting ? "Finding a small prompt..." : "Start writing"}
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
            key={`${activeSession.id}:${activeSession.status}:${activeSession.steps.length}`}
            sessionId={activeSession.id}
            goal={practiceGoal}
            whyThisTask={whyThisTask}
            starterPrompt={starterPrompt}
            initialSteps={activeSession.steps}
            status={activeSession.status}
            mode={isRestoredSession ? "restored" : "today"}
            continuationContext={continuationContext}
            onDone={onDone}
            onPracticeOneMore={() => void startPractice("one_minute")}
            onContinueIdea={isRestoredSession ? continueCurrentIdea : undefined}
            onViewHistory={onShowHistory}
          />
        ) : null}
      </div>
    </div>
  );
}
