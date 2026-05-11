import { useEffect, useState } from "react";

import { continuePracticeSession, getPracticeDays } from "../../api/practice";
import type { PracticeDay, PracticeSession, PracticeStep } from "./types";

interface PracticeHistoryTimelineProps {
  onRestoreSession: (sessionId: number) => void;
}

type HistoryFilter = "all" | "useful" | "needs_practice" | "continued";

const FILTERS: Array<{ id: HistoryFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "useful", label: "Useful" },
  { id: "needs_practice", label: "Needs practice" },
  { id: "continued", label: "Continued" },
];

const formatSessionTime = (value: string) => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Practice session";
  return parsed.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
};

const findStep = (steps: PracticeStep[], type: string) =>
  steps.find((step) => step.step_type === type);

const getFeedbackPreview = (session: PracticeSession) => {
  const feedback = findStep(session.steps, "ai_feedback");
  return String(
    feedback?.ai_response?.one_priority_fix ||
      feedback?.ai_response?.positive_note ||
      session.summary ||
      "No feedback summary yet.",
  );
};

const getFeedbackLabels = (session: PracticeSession) => {
  const labels = session.user_feedback.labels;
  return Array.isArray(labels) ? labels.map(String) : [];
};

export default function PracticeHistoryTimeline({
  onRestoreSession,
}: PracticeHistoryTimelineProps) {
  const [days, setDays] = useState<PracticeDay[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [continuingSessionId, setContinuingSessionId] = useState<number | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getPracticeDays({ q: query, filter })
      .then((response) => {
        if (!cancelled) setDays(response.items || []);
      })
      .catch((err) => {
        console.error("Failed to load practice history", err);
        if (!cancelled) setError("Could not load practice history.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filter, query]);

  const handleContinue = async (sessionId: number) => {
    setContinuingSessionId(sessionId);
    try {
      await continuePracticeSession(sessionId);
    } catch (err) {
      console.error("Failed to continue practice session", err);
      setError("Could not continue that session yet.");
    } finally {
      setContinuingSessionId(null);
    }
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="rounded-[1.75rem] border border-border bg-bg-surface/90 p-4 shadow-sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <label className="text-sm font-medium text-text-secondary md:min-w-72">
            Search practice history
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="mt-2 w-full rounded-2xl border border-border bg-bg-base/80 px-4 py-2 text-sm text-text-primary outline-none focus:border-accent-primary/60"
              placeholder="reason, tired, question..."
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={`rounded-full border px-3 py-2 text-sm font-semibold transition-colors ${
                  filter === item.id
                    ? "border-accent-primary/50 bg-bg-elevated text-text-primary"
                    : "border-border bg-bg-base/70 text-text-secondary hover:border-accent-primary/40 hover:text-text-primary"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
          Loading history...
        </div>
      ) : null}
      {error ? (
        <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
          {error}
        </div>
      ) : null}
      {!loading && !error && days.length === 0 ? (
        <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
          No practice history yet.
        </div>
      ) : null}

      {days.map((day) => (
        <article
          key={day.id}
          className="rounded-[1.75rem] border border-border bg-bg-surface/90 p-4 shadow-sm"
        >
          <div className="flex flex-col gap-1 border-b border-border pb-4 md:flex-row md:items-end md:justify-between">
            <div>
              <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
                {day.local_date} · {day.session_count} sessions · {day.total_minutes} min
              </p>
              <h2 className="mt-2 text-lg font-semibold text-text-primary">
                {day.daily_summary || "Practice day"}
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
              const original = findStep(session.steps, "user_output")?.user_input;
              const revision = findStep(session.steps, "revision")?.user_input;
              const feedbackPreview = getFeedbackPreview(session);
              const feedbackLabels = getFeedbackLabels(session);
              return (
                <div
                  key={session.id}
                  className="rounded-[1.5rem] border border-border bg-bg-base/70 p-4 transition-colors hover:border-accent-primary/40"
                >
                  <p className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                    {formatSessionTime(session.started_at)} · {session.difficulty || "core"}
                  </p>
                  <h3 className="mt-2 text-base font-semibold text-text-primary">
                    {session.ai_recommended_goal || session.title || "Practice"}
                  </h3>
                  {original ? (
                    <p className="mt-3 line-clamp-2 text-sm leading-6 text-text-secondary">
                      {original}
                    </p>
                  ) : null}
                  {revision ? (
                    <p className="mt-2 line-clamp-2 rounded-2xl bg-bg-elevated px-3 py-2 text-sm leading-6 text-text-primary">
                      {revision}
                    </p>
                  ) : null}
                  <p className="mt-2 line-clamp-2 text-sm leading-6 text-text-secondary">
                    {feedbackPreview}
                  </p>
                  {feedbackLabels.length > 0 ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {feedbackLabels.map((label) => (
                        <span
                          key={label}
                          className="rounded-full border border-border bg-bg-surface px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-text-muted"
                        >
                          {label}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => onRestoreSession(session.id)}
                      className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                    >
                      Restore scene
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleContinue(session.id)}
                      disabled={continuingSessionId === session.id}
                      className="rounded-full border border-border bg-bg-surface px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary disabled:opacity-60"
                    >
                      {continuingSessionId === session.id
                        ? "Continuing..."
                        : "Continue variation"}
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
