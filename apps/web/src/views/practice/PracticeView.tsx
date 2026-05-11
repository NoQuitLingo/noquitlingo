import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

import {
  continuePracticeSession,
  getPracticeSession,
  getPracticeToday,
  updatePracticeSettings,
} from "../../api/practice";
import AppTopNav from "../../components/layout/AppTopNav";
import PracticeHistoryTimeline from "./PracticeHistoryTimeline";
import PracticeSettingsPanel from "./PracticeSettingsPanel";
import PracticeSessionRestore from "./PracticeSessionRestore";
import PracticeToday from "./PracticeToday";
import type {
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
        if (!cancelled) setToday(data);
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
    }
  }, [tabParam]);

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
    setActiveTab("today");
    setSearchParams({ session_id: String(sessionId) });
  };

  const backToHistory = () => {
    setRestoredSession(null);
    setSearchParams({});
    setActiveTab("history");
  };

  const continueVariation = async (sessionId: number) => {
    try {
      const response = await continuePracticeSession(sessionId);
      setRestoredSession(response.session);
      setSearchParams({ session_id: String(response.session.id) });
      setActiveTab("today");
    } catch (err) {
      console.error("Failed to continue practice variation", err);
      setError("Could not continue that practice session yet.");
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

  return (
    <div className="flex h-safe-viewport flex-col overflow-hidden bg-bg-base text-text-primary">
      <AppTopNav activeTab="home" />
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 md:px-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
          <header className="rounded-[2rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
            <p className="text-xs uppercase tracking-[0.28em] text-text-muted">
              Practice
            </p>
            <h1 className="mt-2 text-2xl font-semibold text-text-primary">
              Today Practice
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
              Start with one sentence, get light feedback, revise once, and stop
              whenever that is enough.
            </p>
          </header>

          <div className="flex gap-2 rounded-2xl border border-border bg-bg-surface/80 p-1 text-sm">
            {(["today", "history", "settings"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                className={`rounded-xl px-4 py-2 font-medium transition-colors ${
                  activeTab === tab
                    ? "bg-bg-elevated text-text-primary shadow-sm"
                    : "text-text-secondary hover:text-text-primary"
                }`}
                onClick={() => setActiveTab(tab)}
              >
                {tab[0].toUpperCase() + tab.slice(1)}
              </button>
            ))}
          </div>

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
              {restoredSession ? (
                <PracticeSessionRestore
                  session={restoredSession}
                  onBackToHistory={backToHistory}
                  onContinueVariation={(sessionId) => void continueVariation(sessionId)}
                />
              ) : (
                <PracticeToday
                  today={today}
                  initialQuickAction={sessionIdParam ? null : initialQuickAction}
                />
              )}
            </>
          ) : null}
          {!loading && !error && activeTab === "history" ? (
            <PracticeHistoryTimeline onRestoreSession={restoreSession} />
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
