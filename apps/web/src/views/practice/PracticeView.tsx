import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import {
  continuePracticeSession,
  getPracticeSession,
  getPracticeToday,
  updatePracticeSettings,
} from "../../api/practice";
import AppTopNav from "../../components/layout/AppTopNav";
import PracticeHistoryTimeline from "./PracticeHistoryTimeline";
import PracticeSettingsPanel from "./PracticeSettingsPanel";
import PracticeToday from "./PracticeToday";
import type {
  PracticeRecommendResponse,
  PracticeSession,
  PracticeSettingsUpdate,
  PracticeTodayResponse,
} from "./types";

type PracticeTab = "today" | "history" | "settings";

const resolveTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export default function PracticeView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<PracticeTab>("today");
  const [today, setToday] = useState<PracticeTodayResponse | null>(null);
  const [activePractice, setActivePractice] =
    useState<PracticeRecommendResponse | null>(null);
  const [restoredSession, setRestoredSession] = useState<PracticeSession | null>(
    null,
  );
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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
        console.error("Failed to load practice today", err);
        if (!cancelled) setError("Practice is temporarily unavailable.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
        console.error("Failed to restore practice session", err);
        if (!cancelled) setError("Could not restore that practice session.");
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
      console.error("Failed to continue practice variation", err);
      setError("Could not continue that practice session yet.");
    }
  };

  const handleSessionStarted = (response: PracticeRecommendResponse) => {
    setActivePractice(response);
    setToday((current) =>
      current
        ? { ...current, day: response.day, active_session: response.session }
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
      console.error("Failed to refresh active practice session", err);
    }
  };

  const updateSettings = async (changes: PracticeSettingsUpdate) => {
    try {
      const settings = await updatePracticeSettings(changes);
      setToday((current) => (current ? { ...current, settings } : current));
    } catch (err) {
      console.error("Failed to update practice settings", err);
      setError("Could not update practice settings yet.");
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

  const todayForPractice = restoredSession && today
    ? { ...today, active_session: restoredSession }
    : today;

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-bg-base text-text-primary">
      <AppTopNav activeTab="home" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 md:px-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
          <header className="rounded-[2rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
            <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-[0.28em] text-text-muted">
                  Practice
                </p>
                <h1 className="mt-2 text-2xl font-semibold text-text-primary">
                  Today&apos;s sentence
                </h1>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
                  One sentence. One useful fix. Then you&apos;re done.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 md:justify-end">
                {activeTab !== "today" ? (
                  <button
                    type="button"
                    onClick={showToday}
                    className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                  >
                    Today&apos;s sentence
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={showHistory}
                  className="rounded-full border border-border bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
                >
                  Past sentences
                </button>
                <button
                  type="button"
                  onClick={showSettings}
                  className="rounded-full border border-transparent bg-transparent px-3 py-2 text-sm font-semibold text-text-muted transition-colors hover:border-border hover:bg-bg-elevated hover:text-text-primary"
                >
                  Preferences
                </button>
              </div>
            </div>
          </header>

          {loading ? (
            <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
              Loading practice...
            </div>
          ) : null}
          {error ? (
            <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
              {error}
            </div>
          ) : null}
          {!loading && !error && activeTab === "today" ? (
            <>
              {restoreLoading ? (
                <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
                  Restoring practice session...
                </div>
              ) : null}
              {!restoreLoading ? (
                <PracticeToday
                  today={todayForPractice}
                  activePractice={restoredSession ? null : activePractice}
                  initialQuickAction={sessionIdParam ? null : initialQuickAction}
                  restoredSessionId={restoredSession?.id ?? null}
                  onDone={() => navigate("/nav")}
                  onShowHistory={showHistory}
                  onContinueSession={(sessionId) => void continueVariation(sessionId)}
                  onSessionStarted={handleSessionStarted}
                />
              ) : null}
            </>
          ) : null}
          {!loading && !error && activeTab === "history" ? (
            <PracticeHistoryTimeline
              onRestoreSession={restoreSession}
              onContinueSession={(sessionId) => void continueVariation(sessionId)}
            />
          ) : null}
          {!loading && !error && activeTab === "settings" ? (
            today?.settings ? (
              <PracticeSettingsPanel
                settings={today.settings}
                onChange={(changes) => void updateSettings(changes)}
              />
            ) : (
              <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
                Practice settings are temporarily unavailable.
              </div>
            )
          ) : null}
        </div>
      </main>
    </div>
  );
}
