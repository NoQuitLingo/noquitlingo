import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Loader2 } from "lucide-react";

import { apiGet } from "../api/auth";

type BundleBlock = {
  type?: string;
  text?: string;
  sentences?: string[];
  [key: string]: unknown;
};

type ResolvedBundle = {
  id: string;
  title: string;
  source_type: string;
  blocks?: BundleBlock[];
  full_text?: string;
  metadata?: Record<string, unknown>;
};

export default function SourceResolvedStudyView() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const key = searchParams.get("key") || "";
  const sourceId = searchParams.get("source") || "";
  const bookId = searchParams.get("book") || "";

  const [fetchedBundle, setFetchedBundle] = useState<ResolvedBundle | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const legacyBundle = useMemo<ResolvedBundle | null>(() => {
    if (!key) return null;
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as ResolvedBundle;
    } catch {
      return null;
    }
  }, [key]);

  useEffect(() => {
    let cancelled = false;
    if (!sourceId || !bookId) {
      setFetchedBundle(null);
      setError(null);
      setLoading(false);
      return;
    }

    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const payload = (await apiGet(
          `/api/reading-sources/${encodeURIComponent(sourceId)}/bundle?book_id=${encodeURIComponent(bookId)}`,
        )) as { bundle?: ResolvedBundle };
        if (!cancelled) {
          setFetchedBundle(payload.bundle || null);
        }
      } catch (e: unknown) {
        if (!cancelled) {
          setFetchedBundle(null);
          setError(
            e instanceof Error ? e.message : "Failed to load resolved content",
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [bookId, sourceId]);

  const bundle = fetchedBundle || legacyBundle;

  if (loading && !bundle) {
    return (
      <main className="mx-auto w-full max-w-4xl px-5 py-10 lg:px-10">
        <button
          type="button"
          onClick={() => navigate("/nav?collection=reading")}
          className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Reading Sources
        </button>
        <div className="flex min-h-[240px] items-center justify-center rounded-3xl border border-border-default bg-bg-elevated">
          <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
        </div>
      </main>
    );
  }

  if (!bundle) {
    return (
      <main className="mx-auto w-full max-w-4xl px-5 py-10 lg:px-10">
        <button
          type="button"
          onClick={() => navigate("/nav?collection=reading")}
          className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Reading Sources
        </button>
        <div className="rounded-3xl border border-border-default bg-bg-elevated p-6">
          <h1 className="text-xl font-bold text-text-primary">
            No resolved content found
          </h1>
          <p className="mt-2 text-sm text-text-muted">
            Please go back to Reading Sources, choose a book, and click Start
            Study again.
          </p>
          {error ? (
            <p className="mt-2 text-sm text-semantic-danger">{error}</p>
          ) : null}
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-10 lg:px-10">
      <button
        type="button"
        onClick={() => navigate("/nav?collection=reading")}
        className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-primary"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Reading Sources
      </button>

      <header className="mb-6 rounded-3xl border border-border-default bg-bg-elevated p-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
          Plugin Source Study
        </p>
        <h1 className="mt-2 text-2xl font-bold text-text-primary">
          {bundle.title}
        </h1>
        <p className="mt-1 text-xs text-text-muted">
          {bundle.source_type} · {bundle.id}
        </p>
      </header>

      <section className="space-y-4">
        {(bundle.blocks || []).map((block, index) => (
          <article
            key={`${index}-${block.type || "block"}`}
            className="rounded-2xl border border-border-default bg-bg-elevated p-4"
          >
            <p className="text-sm leading-7 text-text-primary">
              {block.text || JSON.stringify(block)}
            </p>
            {(block.sentences || []).length > 0 ? (
              <div className="mt-3 rounded-xl bg-bg-surface p-3">
                {(block.sentences || []).map((sentence, sentenceIndex) => (
                  <p
                    key={sentenceIndex}
                    className="text-xs leading-6 text-text-secondary"
                  >
                    {sentenceIndex + 1}. {sentence}
                  </p>
                ))}
              </div>
            ) : null}
          </article>
        ))}

        {(!bundle.blocks || bundle.blocks.length === 0) && bundle.full_text ? (
          <article className="rounded-2xl border border-border-default bg-bg-elevated p-4">
            <pre className="whitespace-pre-wrap text-sm leading-7 text-text-primary">
              {bundle.full_text}
            </pre>
          </article>
        ) : null}
      </section>
    </main>
  );
}
