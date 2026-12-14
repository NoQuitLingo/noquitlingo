import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import {
  continuePracticeSession,
  getPracticeSessionContext,
  getPracticeSession,
  getPracticeToday,
  updatePracticeSettings,
} from "../../api/practice";
import AppTopNav from "../../components/layout/AppTopNav";
import { useGlobalState } from "../../context/GlobalContext";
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
  const { formatMessage, t } = useI18n();
  const {
    state: {
      settings: { learningLanguage },
    },
  } = useGlobalState();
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
  const [contextError, setContextError] = useState<MessageDescriptor | null>(
    null,
  );
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [loadRetryKey, setLoadRetryKey] = useState(0);
  const [contextRetryKey, setContextRetryKey] = useState(0);
  const initialQuickAction = searchParams.get("quick");
  const sessionIdParam = searchParams.get("session_id");
  const requestedSessionId = Number.parseInt(sessionIdParam ?? "", 10);
  const awaitingRestore =
    Number.isFinite(requestedSessionId) &&
    restoredSession?.id !== requestedSessionId;
  const canDismissError = today && !awaitingRestore;
  const tabParam = searchParams.get("tab");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getPracticeToday(resolveTimezone(), learningLanguage)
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
            titleDescriptor: describeMessage(
              "learning:practice.errors.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:practice.errors.unavailableMessage",
            ),
          },
          { operation: "practice.today.load" },
        );
        if (!cancelled) setError(feedback.messageDescriptor);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadRetryKey, learningLanguage]);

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
    if (!Number.isFinite(requestedSessionId)) {
      setRestoredSession(null);
      return;
    }
    let cancelled = false;
    setActiveTab("today");
    setRestoreLoading(true);
    getPracticeSession(requestedSessionId)
      .then((session) => {
        if (!cancelled) setRestoredSession(session);
      })
      .catch((err) => {
        const feedback = resolveWebActionFailure(
          err,
          {
            titleDescriptor: describeMessage(
              "learning:practice.errors.conversationUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:practice.errors.conversationUnavailableMessage",
            ),
          },
          { operation: "practice.session.restore" },
        );
        if (!cancelled) setError(feedback.messageDescriptor);
      })
      .finally(() => {
        if (!cancelled) setRestoreLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [requestedSessionId, loadRetryKey]);

  const restoreSession = (sessionId: number) => {
    setActivePractice(null);
    setActiveTab("today");
    setSearchParams({ session_id: String(sessionId) });
  };

  const continueVariation = async (session: PracticeSession) => {
    try {
      const response = await continuePracticeSession(session.id, {
        learning_language: session.learning_language,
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
          titleDescriptor: describeMessage(
            "learning:practice.errors.continueTitle",
          ),
          messageDescriptor: describeMessage(
            "learning:practice.errors.continueMessage",
          ),
        },
        { operation: "practice.session.continue" },
      );
      setError(feedback.messageDescriptor);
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
          titleDescriptor: describeMessage(
            "learning:practice.errors.preferencesTitle",
          ),
          messageDescriptor: describeMessage(
            "learning:practice.errors.preferencesMessage",
          ),
        },
        { operation: "practice.settings.update" },
      );
      setError(feedback.messageDescriptor);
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
  const currentSession = awaitingRestore
    ? null
    : restoredSession ||
      activePractice?.session ||
      today?.active_session ||
      null;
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
            titleDescriptor: describeMessage(
              "learning:practice.errors.contextTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:practice.errors.contextMessage",
            ),
          },
          { operation: "practice.context.load" },
        );
        if (!cancelled) setContextError(feedback.messageDescriptor);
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
                  {t("learning:practice.eyebrow")}
                </p>
                <h1 className="mt-2 text-2xl font-semibold text-text-primary">
                  {t("learning:practice.title")}
                </h1>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
                  {t("learning:practice.description")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 md:justify-end">
                {activeTab !== "today" ? (
                  <button
                    type="button"
                    onClick={showToday}
                    className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                  >
                    {t("learning:practice.tabs.conversation")}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={showHistory}
                  className="rounded-full border border-border bg-surface-raised px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary"
                >
                  {t("learning:practice.tabs.history")}
                </button>
                <button
                  type="button"
                  onClick={() => setContextOpen((current) => !current)}
                  disabled={!currentSession}
                  aria-expanded={contextOpen}
                  className="rounded-full border border-border bg-surface-raised px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("learning:practice.tabs.context")}
                </button>
                <button
                  type="button"
                  onClick={showSettings}
                  className="rounded-full border border-transparent bg-transparent px-3 py-2 text-sm font-semibold text-text-muted transition-colors hover:border-border hover:bg-surface-raisedHover hover:text-text-primary"
                >
                  {t("learning:practice.tabs.preferences")}
                </button>
              </div>
            </div>
          </header>

          {contextOpen ? (
            <section className="rounded-[1.75rem] border border-border bg-surface-card/95 p-5 shadow-sm">
              <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.24em] text-text-muted">
                    {t("learning:practice.context.eyebrow")}
                  </p>
                  <h2 className="mt-2 text-lg font-semibold text-text-primary">
                    {t("learning:practice.context.title")}
                  </h2>
                </div>
                <p className="max-w-md text-sm leading-6 text-text-secondary">
                  {t("learning:practice.context.description")}
                </p>
              </div>
              {contextLoading ? (
                <p className="mt-4 text-sm text-text-secondary">
                  {t("learning:practice.context.loading")}
                </p>
              ) : null}
              {contextError ? (
                <div role="alert" className="mt-4 text-sm text-status-error-fg">
                  <p>{formatMessage(contextError)}</p>
                  <button
                    type="button"
                    onClick={() => setContextRetryKey((value) => value + 1)}
                    className="mt-2 rounded-lg border border-status-error-fg/40 px-3 py-2 font-semibold hover:bg-status-error-fg/10"
                  >
                    {t("learning:practice.actions.retry")}
                  </button>
                </div>
              ) : null}
              {contextData && !contextLoading ? (
                <div className="mt-5 grid gap-3 md:grid-cols-2">
                  <div className="rounded-2xl border border-border bg-surface-canvas/70 p-4 md:col-span-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-text-muted">
                      {t("learning:practice.context.summary")}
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
              {t("learning:practice.loading")}
            </div>
          ) : null}
          {error ? (
            <div
              role="alert"
              className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary"
            >
              <p>{formatMessage(error)}</p>
              <button
                type="button"
                onClick={() => {
                  if (canDismissError) {
                    setError(null);
                    return;
                  }
                  setLoadRetryKey((value) => value + 1);
                }}
                className="mt-3 rounded-lg border border-border px-3 py-2 font-semibold text-text-primary hover:bg-surface-raisedHover"
              >
                {t(
                  canDismissError
                    ? "learning:practice.actions.dismiss"
                    : "learning:practice.actions.retry",
                )}
              </button>
            </div>
          ) : null}
          {!loading && (!error || today) && activeTab === "today" ? (
            <>
              {restoreLoading ? (
                <div className="rounded-2xl border border-border bg-surface-card p-5 text-sm text-text-secondary">
                  {t("learning:practice.restoring")}
                </div>
              ) : null}
              {!restoreLoading && !awaitingRestore ? (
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
              learningLanguage={learningLanguage}
              onRestoreSession={restoreSession}
              onContinueSession={continueVariation}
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
                {t("learning:practice.settingsUnavailable")}
              </div>
            )
          ) : null}
        </div>
      </main>
    </div>
  );
}
