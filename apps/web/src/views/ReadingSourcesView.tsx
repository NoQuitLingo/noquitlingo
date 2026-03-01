import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, BookOpen, Loader2, RefreshCw, Trash2 } from "lucide-react";

import { apiDelete, apiGet, apiPost } from "../api/auth";

type ReadingSource = {
  source_id: string;
  name: string;
  source_type?: string;
  status?: string;
  last_sync_at?: string | null;
};

type SourceBook = {
  book_id: string;
  title: string;
  collection_id: string;
  media_type?: string;
};

type ResolvedBundle = {
  id: string;
  title: string;
  source_type: string;
  blocks?: Array<Record<string, unknown>>;
  full_text?: string;
};

export default function ReadingSourcesView() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [preparingBookId, setPreparingBookId] = useState<string | null>(null);

  const [sources, setSources] = useState<ReadingSource[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [booksBySource, setBooksBySource] = useState<
    Record<string, SourceBook[]>
  >({});
  const [booksLoading, setBooksLoading] = useState<Record<string, boolean>>({});

  const activeBooks = useMemo(
    () => (activeSourceId ? booksBySource[activeSourceId] || [] : []),
    [activeSourceId, booksBySource],
  );

  const fetchBooks = useCallback(async (sourceId: string) => {
    setBooksLoading((prev) => ({ ...prev, [sourceId]: true }));
    try {
      const payload = await apiGet<{ items: SourceBook[] }>(
        `/api/reading-sources/${encodeURIComponent(sourceId)}/books`,
      );
      setBooksBySource((prev) => ({
        ...prev,
        [sourceId]: Array.isArray(payload.items) ? payload.items : [],
      }));
    } finally {
      setBooksLoading((prev) => ({ ...prev, [sourceId]: false }));
    }
  }, []);

  const loadSources = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await apiGet<{ items: ReadingSource[] }>(
        "/api/reading-sources",
      );
      const list = Array.isArray(payload.items) ? payload.items : [];
      setSources(list);

      const nextActive =
        list.find((item) => item.source_id === activeSourceId)?.source_id ||
        list[0]?.source_id ||
        null;
      setActiveSourceId(nextActive);
      if (nextActive) {
        await fetchBooks(nextActive);
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to load reading sources",
      );
    } finally {
      setLoading(false);
    }
  }, [activeSourceId, fetchBooks]);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const refreshSource = useCallback(
    async (sourceId: string) => {
      setBusySourceId(sourceId);
      setError(null);
      try {
        await apiPost(
          `/api/reading-sources/${encodeURIComponent(sourceId)}/refresh`,
          {},
        );
        await fetchBooks(sourceId);
        await loadSources();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Refresh failed");
      } finally {
        setBusySourceId(null);
      }
    },
    [fetchBooks, loadSources],
  );

  const removeSource = useCallback(
    async (sourceId: string) => {
      setBusySourceId(sourceId);
      setError(null);
      try {
        await apiDelete(`/api/reading-sources/${encodeURIComponent(sourceId)}`);
        setBooksBySource((prev) => {
          const { [sourceId]: _, ...rest } = prev;
          return rest;
        });
        await loadSources();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Unsubscribe failed");
      } finally {
        setBusySourceId(null);
      }
    },
    [loadSources],
  );

  const startStudy = useCallback(
    async (sourceId: string, bookId: string) => {
      const token = `${sourceId}:${bookId}`;
      setPreparingBookId(token);
      setError(null);
      try {
        const payload = await apiGet<{ bundle: ResolvedBundle }>(
          `/api/reading-sources/${encodeURIComponent(sourceId)}/bundle?book_id=${encodeURIComponent(bookId)}`,
        );
        const bundle = payload.bundle;
        const hasBlocks =
          Array.isArray(bundle?.blocks) && bundle.blocks.length > 0;
        const hasText = Boolean((bundle?.full_text || "").trim());
        if (!hasBlocks && !hasText) {
          setError("Prepared content is empty. Please try another book.");
          return;
        }
        const key = `reading-source-study:${sourceId}:${bookId}:${Date.now()}`;
        sessionStorage.setItem(key, JSON.stringify(bundle));
        navigate(`/sources/study?key=${encodeURIComponent(key)}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to prepare content");
      } finally {
        setPreparingBookId(null);
      }
    },
    [navigate],
  );

  return (
    <main className="mx-auto w-full max-w-6xl px-5 pb-16 pt-8 lg:px-10">
      <button
        type="button"
        onClick={() => navigate("/discover")}
        className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-primary"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Discover
      </button>

      <header className="mb-6">
        <h1 className="text-3xl font-bold tracking-tight text-text-primary">
          Reading Sources
        </h1>
        <p className="mt-2 text-sm text-text-muted">
          Switch sources and open books directly.
        </p>
      </header>

      {error ? (
        <div className="mb-5 rounded-2xl border border-semantic-danger bg-semantic-danger-container p-4 text-sm text-semantic-danger">
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="flex min-h-[260px] items-center justify-center rounded-3xl border border-border-default bg-bg-elevated">
          <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_1fr]">
          <section className="rounded-3xl border border-border-default bg-bg-elevated p-4">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-sm font-semibold text-text-primary">
                My Sources
              </p>
              <button
                type="button"
                onClick={() => void loadSources()}
                className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
              >
                Refresh
              </button>
            </div>

            <div className="space-y-2">
              {sources.map((source) => {
                const active = source.source_id === activeSourceId;
                const busy = source.source_id === busySourceId;
                return (
                  <button
                    key={source.source_id}
                    type="button"
                    onClick={() => {
                      setActiveSourceId(source.source_id);
                      if (!booksBySource[source.source_id]) {
                        void fetchBooks(source.source_id);
                      }
                    }}
                    className={`w-full rounded-xl border p-3 text-left ${
                      active
                        ? "border-accent-primary bg-accent-primary/10"
                        : "border-border-default bg-bg-base"
                    }`}
                  >
                    <p className="truncate text-sm font-semibold text-text-primary">
                      {source.name}
                    </p>
                    <p className="mt-1 text-[11px] text-text-muted">
                      {source.status}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <span
                        onClick={(event) => {
                          event.stopPropagation();
                          void refreshSource(source.source_id);
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-2 py-0.5 text-[10px] font-semibold text-text-secondary"
                      >
                        <RefreshCw className="h-3 w-3" />
                        {busy ? "..." : "Refresh"}
                      </span>
                      <span
                        onClick={(event) => {
                          event.stopPropagation();
                          void removeSource(source.source_id);
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-2 py-0.5 text-[10px] font-semibold text-text-secondary"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </span>
                    </div>
                  </button>
                );
              })}
              {sources.length === 0 ? (
                <p className="text-xs text-text-muted">
                  No subscribed sources yet.
                </p>
              ) : null}
            </div>
          </section>

          <section className="rounded-3xl border border-border-default bg-bg-elevated p-5">
            {!activeSourceId ? (
              <p className="text-sm text-text-muted">
                Select a source to view books.
              </p>
            ) : booksLoading[activeSourceId] ? (
              <div className="inline-flex items-center gap-2 text-sm text-text-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading books...
              </div>
            ) : (
              <div className="space-y-3">
                {activeBooks.map((book) => {
                  const token = `${activeSourceId}:${book.book_id}`;
                  const preparing = preparingBookId === token;
                  return (
                    <article
                      key={book.book_id}
                      className="rounded-2xl border border-border-default bg-bg-base p-4"
                    >
                      <p className="text-sm font-semibold text-text-primary">
                        {book.title}
                      </p>
                      <p className="mt-1 text-[11px] text-text-muted">
                        {book.book_id}
                      </p>
                      <button
                        type="button"
                        disabled={preparing}
                        onClick={() =>
                          void startStudy(activeSourceId, book.book_id)
                        }
                        className="mt-3 inline-flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1 text-xs font-semibold text-text-inverse disabled:opacity-60"
                      >
                        {preparing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <BookOpen className="h-3.5 w-3.5" />
                        )}
                        {preparing ? "Preparing..." : "Start Study"}
                      </button>
                    </article>
                  );
                })}
                {activeBooks.length === 0 ? (
                  <p className="text-sm text-text-muted">
                    No books found in this source.
                  </p>
                ) : null}
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
