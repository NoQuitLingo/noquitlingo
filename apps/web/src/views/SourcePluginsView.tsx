import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Compass, Loader2, Trash2 } from "lucide-react";

import { apiDelete, apiGet, apiPost } from "../api/auth";
import MainRouteHeader from "../components/MainRouteHeader";

type SubscribedSource = {
  source_id: string;
  name: string;
  status?: string;
};

type DiscoverSource = {
  catalog_source_id: string;
  name: string;
  description?: string;
  source_type?: string;
  default_config?: Record<string, unknown>;
  subscribed?: boolean;
  subscribed_count?: number;
  subscribed_sources?: SubscribedSource[];
};

const defaultName = "Economist EPUBs (GitHub)";
const githubCatalogId = "builtin-github-epub-directory";

export default function SourcePluginsView() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removeBusyId, setRemoveBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<DiscoverSource[]>([]);
  const [customName, setCustomName] = useState(defaultName);
  const [indexUrl, setIndexUrl] = useState("");
  const [treeUrl, setTreeUrl] = useState("");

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

  const featuredItems = useMemo(
    () => items.filter((item) => item.catalog_source_id === githubCatalogId),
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

  const unsubscribe = useCallback(
    async (sourceId: string) => {
      setRemoveBusyId(sourceId);
      setError(null);
      try {
        await apiDelete(`/api/reading-sources/${encodeURIComponent(sourceId)}`);
        await loadDiscover();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Unsubscribe failed");
      } finally {
        setRemoveBusyId(null);
      }
    },
    [loadDiscover],
  );

  const subscribeCustomGithub = useCallback(async () => {
    setBusyId("custom-github");
    setError(null);
    try {
      const trimmedIndexUrl = indexUrl.trim();
      if (!trimmedIndexUrl) {
        setError("Index URL is required.");
        return;
      }
      await apiPost("/api/reading-sources/subscribe", {
        catalog_source_id: githubCatalogId,
        display_name: customName.trim() || defaultName,
        config_override: {
          tree_url:
            treeUrl.trim() ||
            "https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist",
          index_url: trimmedIndexUrl,
        },
      });
      await loadDiscover();
      setIndexUrl("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Custom subscribe failed");
    } finally {
      setBusyId(null);
    }
  }, [customName, indexUrl, loadDiscover, treeUrl]);

  return (
    <>
      <div className="relative min-h-screen overflow-hidden bg-bg-base font-sans text-text-primary">
        <div className="fixed inset-0 -z-10 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="fixed inset-0 -z-10 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 h-[600px] w-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 h-[800px] w-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 -z-10 pointer-events-none opacity-[0.02]"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <MainRouteHeader />

        <main className="relative z-10 mx-auto w-full max-w-5xl px-6 pb-28 pt-8 md:px-12">
          <button
            type="button"
            onClick={() => navigate("/nav")}
            className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-4 py-2 text-sm font-semibold text-text-primary"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Dashboard
          </button>

          <header className="mb-8">
            <p className="mb-2 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-3 py-1 text-xs font-semibold uppercase tracking-wide text-text-muted">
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
            <div className="mb-5 rounded-2xl border border-semantic-danger/40 bg-semantic-danger-container p-4 text-sm text-semantic-danger shadow-xl">
              {error}
            </div>
          ) : null}

          <div className="mb-6 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => navigate("/nav?library=reading")}
              className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              Go to Reading Sources
            </button>
          </div>

          {loading ? (
            <div className="flex min-h-[260px] items-center justify-center rounded-3xl border border-border-subtle bg-bg-surface/95">
              <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
            </div>
          ) : (
            <section className="space-y-6">
              <article className="rounded-2xl border border-border bg-bg-surface/95 p-6 shadow-xl backdrop-blur-xl">
                <p className="text-base font-bold text-text-primary">
                  Add custom GitHub source
                </p>
                <p className="mt-1 text-sm text-text-muted">
                  Configure your own `github-epub-source-index.json` and
                  subscribe directly.
                </p>

                <div className="mt-4 grid gap-3">
                  <label className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                    Display Name
                  </label>
                  <input
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    className="rounded-xl border border-border bg-bg-base px-3 py-2 text-sm text-text-primary outline-none focus:border-accent-primary"
                    placeholder="My Economist Source"
                  />

                  <label className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                    Index URL (Required)
                  </label>
                  <input
                    value={indexUrl}
                    onChange={(e) => setIndexUrl(e.target.value)}
                    className="rounded-xl border border-border bg-bg-base px-3 py-2 text-sm text-text-primary outline-none focus:border-accent-primary"
                    placeholder="https://raw.githubusercontent.com/<owner>/<repo>/<ref>/github-epub-source-index.json"
                  />

                  <label className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                    Tree URL (Optional Fallback)
                  </label>
                  <input
                    value={treeUrl}
                    onChange={(e) => setTreeUrl(e.target.value)}
                    className="rounded-xl border border-border bg-bg-base px-3 py-2 text-sm text-text-primary outline-none focus:border-accent-primary"
                    placeholder="https://github.com/<owner>/<repo>/tree/master"
                  />

                  <div>
                    <button
                      type="button"
                      disabled={busyId === "custom-github"}
                      onClick={() => void subscribeCustomGithub()}
                      className="inline-flex items-center gap-1 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse disabled:opacity-60"
                    >
                      {busyId === "custom-github" ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : null}
                      Subscribe Custom Source
                    </button>
                  </div>
                </div>
              </article>

              {featuredItems.map((item) => {
                const busy = busyId === item.catalog_source_id;
                const subscribed = Boolean(item.subscribed);
                const subscribedSources = Array.isArray(item.subscribed_sources)
                  ? item.subscribed_sources
                  : [];
                return (
                  <article
                    key={item.catalog_source_id}
                    className="rounded-2xl border border-border bg-bg-surface/95 p-6 shadow-xl backdrop-blur-xl"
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
                        {subscribedSources.length > 0 ? (
                          <div className="mt-3 space-y-2">
                            {subscribedSources.map((source) => (
                              <div
                                key={source.source_id}
                                className="flex items-center justify-between rounded-xl border border-border bg-bg-base px-3 py-2"
                              >
                                <div>
                                  <p className="text-xs font-semibold text-text-primary">
                                    {source.name}
                                  </p>
                                  <p className="text-[11px] uppercase tracking-wide text-text-muted">
                                    {source.status || "active"}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  disabled={removeBusyId === source.source_id}
                                  onClick={() =>
                                    void unsubscribe(source.source_id)
                                  }
                                  className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-surface px-2.5 py-1 text-[11px] font-semibold text-text-secondary disabled:opacity-60"
                                >
                                  {removeBusyId === source.source_id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                  Unsubscribe
                                </button>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      {subscribed ? null : (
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

              {featuredItems.length === 0 ? (
                <p className="text-sm text-text-muted">
                  No featured source templates configured yet.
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
      </div>
    </>
  );
}
