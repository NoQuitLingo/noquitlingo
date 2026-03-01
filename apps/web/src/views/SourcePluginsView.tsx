import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Compass, Loader2, Sparkles } from "lucide-react";

import { apiGet, apiPost } from "../api/auth";

type DiscoverSource = {
  catalog_source_id: string;
  name: string;
  description?: string;
  source_type?: string;
  default_config?: Record<string, unknown>;
  subscribed?: boolean;
};

const defaultName = "Economist EPUBs (GitHub)";

export default function SourcePluginsView() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<DiscoverSource[]>([]);

  const loadDiscover = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await apiGet<{ items: DiscoverSource[] }>(
        "/api/discover/sources",
      );
      setItems(Array.isArray(payload.items) ? payload.items : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load discover");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDiscover();
  }, [loadDiscover]);

  const hasSubscribed = useMemo(
    () => items.some((item) => Boolean(item.subscribed)),
    [items],
  );

  const subscribe = useCallback(
    async (source: DiscoverSource) => {
      setBusyId(source.catalog_source_id);
      setError(null);
      try {
        await apiPost("/api/reading-sources/subscribe", {
          catalog_source_id: source.catalog_source_id,
          display_name:
            source.catalog_source_id === "builtin-github-epub-directory"
              ? defaultName
              : source.name,
        });
        await loadDiscover();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Subscribe failed");
      } finally {
        setBusyId(null);
      }
    },
    [loadDiscover],
  );

  return (
    <main className="mx-auto w-full max-w-5xl px-5 pb-16 pt-8 lg:px-10">
      <button
        type="button"
        onClick={() => navigate("/nav")}
        className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-primary"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Dashboard
      </button>

      <header className="mb-8">
        <p className="mb-2 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-3 py-1 text-xs font-semibold uppercase tracking-wide text-text-muted">
          <Compass className="h-3.5 w-3.5" />
          Discover
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-text-primary">
          Discover reading sources
        </h1>
        <p className="mt-2 text-sm text-text-muted">
          Subscribe once, then read books from your Reading Sources page.
        </p>
      </header>

      {error ? (
        <div className="mb-5 rounded-2xl border border-semantic-danger bg-semantic-danger-container p-4 text-sm text-semantic-danger">
          {error}
        </div>
      ) : null}

      <div className="mb-6 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => navigate("/nav?collection=reading")}
          className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse"
        >
          Go to Reading Sources
        </button>
      </div>

      {loading ? (
        <div className="flex min-h-[260px] items-center justify-center rounded-3xl border border-border-default bg-bg-elevated">
          <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
        </div>
      ) : (
        <section className="space-y-3">
          {items.map((item) => {
            const busy = busyId === item.catalog_source_id;
            const subscribed = Boolean(item.subscribed);
            return (
              <article
                key={item.catalog_source_id}
                className="rounded-2xl border border-border-default bg-bg-elevated p-5"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-lg font-bold text-text-primary">
                      {item.name}
                    </p>
                    <p className="mt-1 text-sm text-text-muted">
                      {item.description || item.catalog_source_id}
                    </p>
                    <p className="mt-1 text-[11px] uppercase tracking-wide text-text-muted">
                      {item.source_type || "source"}
                    </p>
                  </div>
                  {subscribed ? (
                    <button
                      type="button"
                      onClick={() => navigate("/nav?collection=reading")}
                      className="inline-flex items-center gap-1 rounded-full bg-semantic-success px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Subscribed
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void subscribe(item)}
                      className="inline-flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1.5 text-xs font-semibold text-text-inverse disabled:opacity-60"
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : null}
                      Subscribe
                    </button>
                  )}
                </div>
              </article>
            );
          })}

          {items.length === 0 ? (
            <p className="text-sm text-text-muted">
              No discover sources configured.
            </p>
          ) : null}

          {!hasSubscribed ? (
            <p className="pt-2 text-xs text-text-muted">
              Tip: subscribe to a source first, then open Reading Sources to
              switch between source book lists.
            </p>
          ) : null}
        </section>
      )}
    </main>
  );
}
