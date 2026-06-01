import { analyticsApi, type AnalyticsEventRecord } from "@lumoralingo/api";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ChevronLeft, RefreshCw, Send, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";

import {
  clearAnalyticsTrackerDebugState,
  flushAnalyticsTrackerNow,
  getAnalyticsTrackerDebugSnapshot,
  subscribeAnalyticsTrackerDebug,
  trackSampleAnalyticsEvent,
} from "../../utils/analyticsTracker";
import { toDisplayEvents } from "./analyticsTrackerDebugUtils";

const PAGE_SIZE = 50;

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-2xl border border-border bg-surface-card p-4">
      <div className="text-[11px] font-mono uppercase tracking-[0.25em] text-text-muted">
        {label}
      </div>
      <div className="mt-3 text-2xl font-semibold text-text-primary">
        {value}
      </div>
    </div>
  );
}

export default function AnalyticsTrackerDebugView() {
  const navigate = useNavigate();
  const [serverEvents, setServerEvents] = useState<AnalyticsEventRecord[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [expandedEventId, setExpandedEventId] = useState<number | null>(null);
  const [moduleFilter, setModuleFilter] = useState("");
  const [eventNameFilter, setEventNameFilter] = useState("");
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const snapshot = useSyncExternalStore(
    subscribeAnalyticsTrackerDebug,
    getAnalyticsTrackerDebugSnapshot,
    getAnalyticsTrackerDebugSnapshot,
  );

  const loadServerEvents = async (pageIndex: number = page) => {
    setEventsLoading(true);
    try {
      const response = await analyticsApi.getEvents({
        limit: PAGE_SIZE,
        offset: pageIndex * PAGE_SIZE,
        module: moduleFilter.trim() || undefined,
        event_name: eventNameFilter.trim() || undefined,
      });
      setServerEvents(toDisplayEvents(response.items));
      setTotal(response.total);
    } catch {
      setServerEvents([]);
      setTotal(0);
    } finally {
      setEventsLoading(false);
    }
  };

  useEffect(() => {
    void loadServerEvents(page);
  }, [page]);

  const compressedEvents = useMemo(() => serverEvents, [serverEvents]);

  return (
    <div className="min-h-screen bg-surface-canvas text-text-primary">
      <div className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-10 md:px-10">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => navigate("/debug")}
              className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-surface-card text-text-secondary transition hover:bg-surface-raised hover:text-text-primary"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div>
              <p className="text-xs font-mono uppercase tracking-[0.3em] text-text-muted">
                Frontend Analytics
              </p>
              <h1 className="text-3xl font-serif font-bold">
                Tracker Inspector
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              onClick={() => trackSampleAnalyticsEvent()}
              className="inline-flex items-center gap-2 rounded-xl border border-action-primary-bg/30 bg-action-primary-bg/10 px-4 py-2 text-sm font-medium text-action-primary-bg transition hover:bg-action-primary-bg/15"
            >
              <Send className="h-4 w-4" />
              Sample Event
            </button>
            <button
              onClick={() => {
                void flushAnalyticsTrackerNow();
                void loadServerEvents();
              }}
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition hover:bg-surface-raised"
            >
              <RefreshCw className="h-4 w-4" />
              Flush Now
            </button>
            <button
              onClick={() => {
                clearAnalyticsTrackerDebugState();
                void loadServerEvents();
              }}
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface-card px-4 py-2 text-sm font-medium text-text-primary transition hover:bg-surface-raised"
            >
              <Trash2 className="h-4 w-4" />
              Clear Debug State
            </button>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <StatCard
            label="Initialized"
            value={snapshot.initialized ? "Yes" : "No"}
          />
          <StatCard label="Queue Length" value={snapshot.queueLength} />
          <StatCard
            label="Flushing"
            value={snapshot.isFlushing ? "Yes" : "No"}
          />
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-border bg-surface-card p-5">
            <h2 className="text-lg font-semibold">Tracked Event History</h2>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <input
                value={moduleFilter}
                onChange={(e) => setModuleFilter(e.target.value)}
                placeholder="Filter module (e.g. reading)"
                className="rounded-lg border border-border bg-surface-canvas px-3 py-2 text-sm text-text-primary"
              />
              <input
                value={eventNameFilter}
                onChange={(e) => setEventNameFilter(e.target.value)}
                placeholder="Filter event_name"
                className="rounded-lg border border-border bg-surface-canvas px-3 py-2 text-sm text-text-primary"
              />
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <div className="text-xs text-text-muted">Total: {total}</div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setPage(0);
                    void loadServerEvents(0);
                  }}
                  className="rounded border border-border px-2 py-1 text-xs text-text-secondary hover:bg-surface-raised"
                >
                  Apply
                </button>
                <button
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded border border-border px-2 py-1 text-xs text-text-secondary disabled:opacity-40 hover:bg-surface-raised"
                >
                  Prev
                </button>
                <span className="text-xs text-text-muted">Page {page + 1}</span>
                <button
                  disabled={(page + 1) * PAGE_SIZE >= total}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-border px-2 py-1 text-xs text-text-secondary disabled:opacity-40 hover:bg-surface-raised"
                >
                  Next
                </button>
              </div>
            </div>
            <div className="mt-4 space-y-2">
              {eventsLoading ? (
                <div className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-text-muted">
                  Loading event history...
                </div>
              ) : compressedEvents.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-text-muted">
                  No events for current filters.
                </div>
              ) : (
                compressedEvents.map((event) => {
                  const isExpanded = expandedEventId === event.id;
                  return (
                    <div
                      key={event.id}
                      className="rounded-xl border border-border bg-surface-canvas"
                    >
                      <button
                        onClick={() =>
                          setExpandedEventId(isExpanded ? null : event.id)
                        }
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="truncate font-medium text-text-primary">
                            {event.event_name}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-text-muted">
                            <span>
                              {event.module}/{event.action}
                            </span>
                            {event.source_type ? (
                              <span>{event.source_type}</span>
                            ) : null}
                            {event.content_id ? (
                              <span className="truncate max-w-[240px]">
                                {event.content_id}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <div className="shrink-0 text-[11px] text-text-muted">
                          {new Date(event.occurred_at).toLocaleTimeString()}
                        </div>
                      </button>
                      {isExpanded ? (
                        <pre className="overflow-x-auto border-t border-border p-3 text-xs text-text-secondary">
                          {JSON.stringify(event, null, 2)}
                        </pre>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="rounded-2xl border border-border bg-surface-card p-5">
            <h2 className="text-lg font-semibold">Flush History</h2>
            <div className="mt-4 space-y-3">
              {snapshot.flushHistory.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-text-muted">
                  No flush attempts recorded yet.
                </div>
              ) : (
                snapshot.flushHistory.map((entry, index) => (
                  <div
                    key={`${entry.startedAt}-${index}`}
                    className="rounded-xl border border-border bg-surface-canvas p-4 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-medium text-text-primary">
                        {entry.success ? "Success" : "Failed"}
                      </span>
                      <span className="text-text-muted">{entry.transport}</span>
                      <span className="text-text-muted">
                        {entry.eventCount} events
                      </span>
                    </div>
                    <div className="mt-2 text-xs text-text-muted">
                      Started: {new Date(entry.startedAt).toLocaleString()}
                    </div>
                    {entry.finishedAt ? (
                      <div className="mt-1 text-xs text-text-muted">
                        Finished: {new Date(entry.finishedAt).toLocaleString()}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
