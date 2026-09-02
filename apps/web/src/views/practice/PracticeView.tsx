import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

import {
  continuePracticeSession,
  getPracticeSessionContext,
  getPracticeSession,
  getPracticeToday,
  updatePracticeSettings,
} from "../../api/practice";
import AppTopNav from "../../components/layout/AppTopNav";
import PracticeHistoryTimeline from "./PracticeHistoryTimeline";
import PracticeSettingsPanel from "./PracticeSettingsPanel";
import PracticeToday from "./PracticeToday";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import type {
  PracticeContextRead,
  PracticeRecommendResponse,
  PracticeSession,
  PracticeSettingsUpdate,
  PracticeTodayResponse,
} from "./types";

type PracticeTab = "today" | "history" | "settings";

const resolveTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export default function PracticeView() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<PracticeTab>("today");
  const [today, setToday] = useState<PracticeTodayResponse | null>(null);
  const [activePractice, setActivePractice] =
    useState<PracticeRecommendResponse | null>(null);
  const [restoredSession, setRestoredSession] =
    useState<PracticeSession | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextData, setContextData] = useState<PracticeContextRead | null>(
    null,
  );
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadRetryKey, setLoadRetryKey] = useState(0);
  const [contextRetryKey, setContextRetryKey] = useState(0);
  const initialQuickAction = searchParams.get("quick");
  const sessionIdParam = searchParams.get("session_id");
  const tabParam = searchParams.get("tab");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getPracticeToday(resolveTimezone())
      .then((data) => {
        if (!cancelled) {
          setToday(data);
          if (data.active_session) setActivePractice(null);
        }
      })
      .catch((err) => {
        const feedback = resolveWebActionFailure(
          err,
          {
            title: "Practice unavailable",
            message: "We couldn't load Practice. Try again.",
          },
          { operation: "practice.today.load" },
        );
        if (!cancelled) setError(feedback.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadRetryKey]);

  useEffect(() => {
    if (
      tabParam === "today" ||
      tabParam === "history" ||
      tabParam === "settings"
    ) {
      setActiveTab(tabParam);
    } else if (!sessionIdParam) {
      setActiveTab("today");
    }
  }, [sessionIdParam, tabParam]);

  useEffect(() => {
    if (!sessionIdParam) {
      setRestoredSession(null);
      return;
    }
    const sessionId = Number.parseInt(sessionIdParam, 10);
    if (!Number.isFinite(sessionId)) return;
    let cancelled = false;
    setActiveTab("today");
    setRestoreLoading(true);
    getPracticeSession(sessionId)
      .then((session) => {
        if (!cancelled) setRestoredSession(session);
      })
      .catch((err) => {
        const feedback = resolveWebActionFailure(
          err,
          {
            title: "Conversation unavailable",
            message:
              "We couldn't restore that practice conversation. Try again.",
          },
          { operation: "practice.session.restore" },
        );
        if (!cancelled) setError(feedback.message);
      })
      .finally(() => {
        if (!cancelled) setRestoreLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionIdParam]);

  const restoreSession = (sessionId: number) => {
    setActivePractice(null);
    setActiveTab("today");
    setSearchParams({ session_id: String(sessionId) });
  };

  const continueVariation = async (sessionId: number) => {
    try {
      const response = await continuePracticeSession(sessionId, {
        timezone: resolveTimezone(),
      });
      setActivePractice(response);
      setRestoredSession(null);
      setToday((current) =>
        current
          ? { ...current, day: response.day, active_session: response.session }
          : current,
      );
      setSearchParams({});
      setActiveTab("today");
    } catch (err) {
      const feedback = resolveWebActionFailure(
        err,
        {
          title: "Conversation not continued",
          message:
            "We couldn't continue that practice conversation. Try again.",
        },
        { operation: "practice.session.continue" },
      );
      setError(feedback.message);
    }
  };

  const handleSessionStarted = (response: PracticeRecommendResponse) => {
    setActivePractice(response);
    setRestoredSession(null);
    setToday((current) =>
      current
        ? { ...current, day: response.day, active_session: response.session }
        : current,
    );
  };

  const handleSessionUpdated = (session: PracticeSession) => {
    setActivePractice((current) =>
      current && current.session.id === session.id
        ? { ...current, session }
        : current,
    );
    setRestoredSession((current) =>
      current && current.id === session.id ? session : current,
    );
    setToday((current) =>
      current && current.active_session?.id === session.id
        ? { ...current, active_session: session }
        : current,
    );
  };

  const refreshCurrentSession = async () => {
    const sessionId = activePractice?.session.id ?? today?.active_session?.id;
    if (!sessionId) return;
    try {
      const session = await getPracticeSession(sessionId);
      setActivePractice((current) =>
        current && current.session.id === session.id
          ? { ...current, session }
          : current,
      );
      setToday((current) =>
        current ? { ...current, active_session: session } : current,
      );
    } catch (err) {
      reportWebActionFailure(err, {
        operation: "practice.session.refresh",
        severity: "warning",
      });
    }
  };

  const updateSettings = async (changes: PracticeSettingsUpdate) => {
    try {
      const settings = await updatePracticeSettings(changes);
      setToday((current) => (current ? { ...current, settings } : current));
    } catch (err) {
      const feedback = resolveWebActionFailure(
        err,
        {
          title: "Preferences not updated",
          message: "We couldn't update your practice preferences. Try again.",
        },
        { operation: "practice.settings.update" },
      );
      setError(feedback.message);
    }
  };

  const showToday = () => {
    setRestoredSession(null);
    setSearchParams({});
    setActiveTab("today");
    void refreshCurrentSession();
  };

  const showHistory = () => {
    setRestoredSession(null);
    setSearchParams({ tab: "history" });
    setActiveTab("history");
  };

  const showSettings = () => {
    setRestoredSession(null);
    setSearchParams({ tab: "settings" });
    setActiveTab("settings");
  };

  const todayForPractice =
    restoredSession && today
      ? { ...today, active_session: restoredSession }
      : today;
  const currentSession =
    restoredSession || activePractice?.session || today?.active_session || null;
  const currentSessionId = currentSession?.id ?? null;
  const currentSessionStepCount = currentSession?.steps.length ?? 0;

  useEffect(() => {
    if (!contextOpen || !currentSessionId) return;
    let cancelled = false;
    setContextLoading(true);
    setContextError(null);
    getPracticeSessionContext(currentSessionId)
      .then((data) => {
        if (!cancelled) setContextData(data);
      })
      .catch((err) => {
        const feedback = resolveWebActionFailure(
          err,
          {
            title: "Context unavailable",
            message: "We couldn't load this practice context. Try again.",
          },
          { operation: "practice.context.load" },
        );
        if (!cancelled) setContextError(feedback.message);
      })
      .finally(() => {
        if (!cancelled) setContextLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [contextOpen, contextRetryKey, currentSessionId, currentSessionStepCount]);

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-surface-canvas text-text-primary">
      <AppTopNav activeTab="home" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 md:px-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
          <header className="rounded-[2rem] border border-border bg-surface-card/90 p-5 shadow-sm">
            <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-[0.28em] text-text-muted">
                  Practice
                </p>
                <h1 className="mt-2 text-2xl font-semibold text-text-primary">
                  Practice conversation
                </h1>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
                  Natural language first. Lumora uses your context to choose the
                  next useful move.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 md:justify-end">
                {activeTab !== "today" ? (
                  <button
                    type="button"
                    onClick={showToday}
                    className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                  >
                    Conversation
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={showHistory}
                  className="rounded-full border border-border bg-surface-raised px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary"
                >
                  History
                </button>
                <button
                  type="button"
                  onClick={() => setContextOpen((current) => !current)}
                  disabled={!currentSession}
                  aria-expanded={contextOpen}
                  className="rounded-full border border-border bg-surface-raised px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Context
                </button>
                <button
                  type="button"
                  onClick={showSettings}
                  className="rounded-full border border-transparent bg-transparent px-3 py-2 text-sm font-semibold text-text-muted transition-colors hover:border-border hover:bg-surface-raised hover:text-text-primary"
                >
                  Preferences
                </button>
              </div>
            </div>
          </header>

          {contextOpen ? (
            <section className="rounded-[1.75rem] border border-border bg-surface-card/95 p-5 shadow-sm">
              <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
                    weAI context
                  </p>
                  <h2 className="mt-2 text-lg font-semibold text-text-primary">
                    What Lumora is using now
                  </h2>
                </div>
                <p className="max-w-md text-sm leading-6 text-text-secondary">
                  This is a readable summary of the injected context, not the
                  raw hidden prompt.
                </p>
              </div>
              {contextLoading ? (
                <p className="mt-4 text-sm text-text-secondary">
                  Loading context...
                </p>
              ) : null}
              {contextError ? (
                <div role="alert" className="mt-4 text-sm text-status-error-fg">
                  <p>{contextError}</p>
                  <button
                    type="button"
                    onClick={() => setContextRetryKey((value) => value + 1)}
                    className="mt-2 rounded-lg border border-status-error-fg/40 px-3 py-2 font-semibold hover:bg-status-error-fg/10"
                  >
                    Try again
                  </button>
                </div>
              ) : null}
              {contextData && !contextLoading ? (
                <div className="mt-5 grid gap-3 md:grid-cols-2">
                  <div className="rounded-2xl border border-border bg-surface-canvas/70 p-4 md:col-span-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      Summary
                    </p>
                    <p className="mt-2 text-sm leading-6 text-text-primary">
                      {contextData.summary}
                    </p>
                  </div>
                  {contextData.sections.map((section) => (
                    <div
                      key={section.title}
                      className="rounded-2xl border border-border bg-surface-canvas/70 p-4"
                    >
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                        {section.title}
                      </p>
                      <ul className="mt-3 space-y-2 text-sm leading-6 text-text-secondary">
                        {section.items.map((item, index) => (
                          <li key={`${section.title}-${index}`}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}

          {loading ? (
            <div
              role="status"
              className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary"
            >
              Loading practice...
            </div>
          ) : null}
          {error ? (
            <div
              role="alert"
              className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary"
            >
              <p>{error}</p>
              <button
                type="button"
                onClick={() => {
                  if (today) {
                    setError(null);
                    return;
                  }
                  setLoadRetryKey((value) => value + 1);
                }}
                className="mt-3 rounded-lg border border-border px-3 py-2 font-semibold text-text-primary hover:bg-surface-raised"
              >
                {today ? "Dismiss" : "Try again"}
              </button>
            </div>
          ) : null}
          {!loading && (!error || today) && activeTab === "today" ? (
            <>
              {restoreLoading ? (
                <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary">
                  Restoring practice session...
                </div>
              ) : null}
              {!restoreLoading ? (
                <PracticeToday
                  today={todayForPractice}
                  activePractice={restoredSession ? null : activePractice}
                  initialQuickAction={
                    sessionIdParam ? null : initialQuickAction
                  }
                  restoredSessionId={restoredSession?.id ?? null}
                  onSessionStarted={handleSessionStarted}
                  onSessionUpdated={handleSessionUpdated}
                />
              ) : null}
            </>
          ) : null}
          {!loading && (!error || today) && activeTab === "history" ? (
            <PracticeHistoryTimeline
              onRestoreSession={restoreSession}
              onContinueSession={(sessionId) =>
                void continueVariation(sessionId)
              }
            />
          ) : null}
          {!loading && (!error || today) && activeTab === "settings" ? (
            today?.settings ? (
              <PracticeSettingsPanel
                settings={today.settings}
                onChange={(changes) => void updateSettings(changes)}
              />
            ) : (
              <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary">
                Practice settings are temporarily unavailable.
              </div>
            )
          ) : null}
        </div>
      </main>
    </div>
  );
}
