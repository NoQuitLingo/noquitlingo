import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { getPracticeToday } from "../../api/practice";
import AppTopNav from "../../components/layout/AppTopNav";
import PracticeToday from "./PracticeToday";
import type { PracticeTodayResponse } from "./types";

type PracticeTab = "today" | "history" | "settings";

const resolveTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export default function PracticeView() {
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<PracticeTab>("today");
  const [today, setToday] = useState<PracticeTodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const initialQuickAction = searchParams.get("quick");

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
            <PracticeToday
              today={today}
              initialQuickAction={initialQuickAction}
            />
          ) : null}
          {!loading && !error && activeTab === "history" ? (
            <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
              History timeline
            </div>
          ) : null}
          {!loading && !error && activeTab === "settings" ? (
            <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">
              Practice settings
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
