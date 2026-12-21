import { useEffect, useRef, useState } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { recommendPracticeSession } from "../../api/practice";
import type {
  PracticeRecommendResponse,
  PracticeSession,
  PracticeTodayResponse,
  PracticeTurnResponse,
} from "./types";
import PracticeStepper from "./PracticeStepper";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

interface PracticeTodayProps {
  today: PracticeTodayResponse | null;
  activePractice?: PracticeRecommendResponse | null;
  initialQuickAction?: string | null;
  restoredSessionId?: number | null;
  onSessionStarted?: (response: PracticeRecommendResponse) => void;
  onSessionUpdated?: (session: PracticeSession) => void;
  submitTurn?: (
    sessionId: number,
    payload: { message: string },
  ) => Promise<PracticeTurnResponse>;
}

const resolveTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export default function PracticeToday({
  today,
  activePractice,
  initialQuickAction,
  restoredSessionId,
  onSessionStarted,
  onSessionUpdated,
  submitTurn,
}: PracticeTodayProps) {
  const { formatMessage, t } = useI18n();
  const [recommendation, setRecommendation] =
    useState<PracticeRecommendResponse | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [startRetryKey, setStartRetryKey] = useState(0);
  const autoStartedRef = useRef(false);

  useEffect(() => {
    if (
      autoStartedRef.current ||
      restoredSessionId ||
      recommendation ||
      activePractice ||
      today?.active_session ||
      !today
    ) {
      return;
    }
    autoStartedRef.current = true;
    const startInitialPractice = async () => {
      setStarting(true);
      setError(null);
      try {
        const response = await recommendPracticeSession({
          learning_language: today.day.learning_language,
          quick_action: initialQuickAction || "one_minute",
          timezone: today.day.timezone || resolveTimezone(),
        });
        setRecommendation(response);
        onSessionStarted?.(response);
      } catch (err) {
        const feedback = resolveWebActionFailure(
          err,
          {
            titleDescriptor: describeMessage(
              "learning:practice.errors.startTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:practice.errors.startMessage",
            ),
          },
          { operation: "practice.session.start" },
        );
        setError(feedback.messageDescriptor);
      } finally {
        setStarting(false);
      }
    };
    void startInitialPractice();
  }, [
    activePractice,
    initialQuickAction,
    onSessionStarted,
    recommendation,
    restoredSessionId,
    startRetryKey,
    today,
  ]);

  const activeSession =
    recommendation?.session ||
    activePractice?.session ||
    today?.active_session ||
    null;
  const activeRecommendation =
    recommendation?.recommendation || activePractice?.recommendation || null;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-5">
        {!activeSession && starting ? (
          <section className="rounded-[2rem] border border-border bg-surface-card/95 p-5 shadow-sm md:p-6">
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-sm font-semibold text-action-primary-bg">
                L
              </div>
              <div className="min-w-0 rounded-[1.5rem] border border-border bg-surface-raised px-4 py-3">
                <p className="text-xs uppercase tracking-[0.22em] text-text-muted">
                  {t("learning:practice.today.coach")}
                </p>
                <p className="mt-2 text-sm leading-6 text-text-secondary">
                  {t("learning:practice.today.preparing")}
                </p>
              </div>
            </div>
          </section>
        ) : null}

        {error ? (
          <section
            role="alert"
            className="rounded-2xl border border-border bg-surface-card p-4 text-sm text-status-error-fg"
          >
            <p>{formatMessage(error)}</p>
            <button
              type="button"
              onClick={() => {
                autoStartedRef.current = false;
                setStartRetryKey((value) => value + 1);
              }}
              className="mt-3 rounded-lg border border-border px-3 py-2 font-semibold text-text-primary hover:bg-surface-raisedHover"
            >
              {t("learning:practice.actions.retry")}
            </button>
          </section>
        ) : null}

        {activeSession ? (
          <PracticeStepper
            key={`${activeSession.id}:${activeSession.status}:${activeSession.steps.length}`}
            session={activeSession}
            recommendation={activeRecommendation}
            onSessionUpdated={onSessionUpdated}
            submitTurn={submitTurn}
          />
        ) : null}
      </div>
    </div>
  );
}
