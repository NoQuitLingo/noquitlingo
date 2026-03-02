import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Compass,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";

import { apiDelete, apiGet, apiPost } from "../api/auth";
import MainRouteHeader from "../components/MainRouteHeader";

type SubscribedSource = {
  source_id: string;
  name: string;
  status?: string;
};

type DiscoverSource = {
  source_definition_id: string;
  name: string;
  description?: string;
  source_type?: string;
  connector_type?: string;
  resource_domain?: string;
  default_config?: Record<string, unknown>;
  subscribed?: boolean;
  subscribed_count?: number;
  subscribed_sources?: SubscribedSource[];
};

type SourceRegistry = {
  registry_id: string;
  name: string;
  url: string;
  enabled: boolean;
  builtin: boolean;
};

type BookSearchHit = {
  source_id: string;
  source_name: string;
  book: {
    book_id: string;
    title: string;
    collection_id?: string;
    media_type?: string;
  };
};

type DiscoverResponse = {
  items: DiscoverSource[];
  registries?: SourceRegistry[];
};

const githubCatalogId = "builtin-github-epub-directory";
const defaultName = "Economist EPUBs (GitHub)";

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removeBusyId, setRemoveBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [discoverQuery, setDiscoverQuery] = useState("");
  const [bookQuery, setBookQuery] = useState("");
  const [bookSearching, setBookSearching] = useState(false);

  const [items, setItems] = useState<DiscoverSource[]>([]);
  const [registries, setRegistries] = useState<SourceRegistry[]>([]);
  const [bookHits, setBookHits] = useState<BookSearchHit[]>([]);

  const [newRegistryName, setNewRegistryName] = useState("");
  const [newRegistryUrl, setNewRegistryUrl] = useState("");
  const [registryBusy, setRegistryBusy] = useState(false);

  const loadDiscover = useCallback(
    async (queryText: string, opts?: { refresh?: boolean }) => {
      setLoading(true);
      setError(null);
      try {
        const query = queryText.trim();
        const params = new URLSearchParams();
        if (query) {
          params.set("q", query);
        }
        if (opts?.refresh) {
          params.set("refresh", "true");
        }
        const suffix = params.toString();
        const payload = await apiGet<DiscoverResponse>(
          suffix ? `/api/discover/sources?${suffix}` : "/api/discover/sources",
        );
        setItems(Array.isArray(payload.items) ? payload.items : []);
        setRegistries(
          Array.isArray(payload.registries) ? payload.registries : [],
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load discover");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadDiscover("");
  }, [loadDiscover]);

  const subscribe = useCallback(
    async (source: DiscoverSource) => {
      setBusyId(source.source_definition_id);
      setError(null);
      try {
        await apiPost("/api/reading-sources/subscribe", {
          source_definition_id: source.source_definition_id,
          display_name:
            source.source_definition_id === githubCatalogId
              ? defaultName
              : source.name,
        });
        await loadDiscover(discoverQuery);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Subscribe failed");
      } finally {
        setBusyId(null);
      }
    },
    [discoverQuery, loadDiscover],
  );

  const unsubscribe = useCallback(
    async (sourceId: string) => {
      setRemoveBusyId(sourceId);
      setError(null);
      try {
        await apiDelete(`/api/reading-sources/${encodeURIComponent(sourceId)}`);
        await loadDiscover(discoverQuery);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Unsubscribe failed");
      } finally {
        setRemoveBusyId(null);
      }
    },
    [discoverQuery, loadDiscover],
  );

  const addRegistry = useCallback(async () => {
    const url = newRegistryUrl.trim();
    if (!url) {
      setError("Registry URL is required.");
      return;
    }
    setRegistryBusy(true);
    setError(null);
    try {
      await apiPost("/api/source-registries", {
        name: newRegistryName.trim() || undefined,
        url,
      });
      setNewRegistryName("");
      setNewRegistryUrl("");
      await loadDiscover(discoverQuery, { refresh: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add registry");
    } finally {
      setRegistryBusy(false);
    }
  }, [discoverQuery, loadDiscover, newRegistryName, newRegistryUrl]);

  const removeRegistry = useCallback(
    async (registryId: string) => {
      setRegistryBusy(true);
      setError(null);
      try {
        await apiDelete(
          `/api/source-registries/${encodeURIComponent(registryId)}`,
        );
        await loadDiscover(discoverQuery, { refresh: true });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to delete registry");
      } finally {
        setRegistryBusy(false);
      }
    },
    [discoverQuery, loadDiscover],
  );

  const searchBooks = useCallback(async () => {
    const q = bookQuery.trim();
    if (!q) {
      setBookHits([]);
      return;
    }
    setBookSearching(true);
    setError(null);
    try {
      const payload = await apiGet<{ items?: BookSearchHit[] }>(
        `/api/reading-sources/search-books?q=${encodeURIComponent(q)}`,
      );
      setBookHits(Array.isArray(payload.items) ? payload.items : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Book search failed");
    } finally {
      setBookSearching(false);
    }
  }, [bookQuery]);

  const featuredItems = useMemo(
    () => items.filter((item) => item.source_definition_id === githubCatalogId),
    [items],
  );

  return (
    <div className="relative min-h-screen overflow-hidden bg-bg-base font-sans text-text-primary">
      <div className="fixed inset-0 -z-10 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
      <MainRouteHeader />

      <main className="relative z-10 mx-auto w-full max-w-6xl px-6 pb-28 pt-8 md:px-12">
        <button
          type="button"
          onClick={() => navigate("/nav")}
          className="mb-6 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-4 py-2 text-sm font-semibold text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Dashboard
        </button>

        <header className="mb-6">
          <p className="mb-2 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-3 py-1 text-xs font-semibold uppercase tracking-wide text-text-muted">
            <Compass className="h-3.5 w-3.5" />
            Source Registry
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-text-primary">
            Discover and subscribe sources
          </h1>
          <p className="mt-2 text-sm text-text-muted">
            Manage registry endpoints, search available source templates, and
            subscribe in one place.
          </p>
        </header>

        {error ? (
          <div className="mb-5 rounded-2xl border border-semantic-danger/40 bg-semantic-danger-container p-4 text-sm text-semantic-danger shadow-xl">
            {error}
          </div>
        ) : null}

        <section className="mb-6 rounded-2xl border border-border bg-bg-surface/95 p-6 shadow-xl">
          <div className="grid gap-3 md:grid-cols-3">
            <input
              value={newRegistryName}
              onChange={(e) => setNewRegistryName(e.target.value)}
              className="rounded-xl border border-border bg-bg-base px-3 py-2 text-sm outline-none focus:border-accent-primary"
              placeholder="Registry name (optional)"
            />
            <input
              value={newRegistryUrl}
              onChange={(e) => setNewRegistryUrl(e.target.value)}
              className="rounded-xl border border-border bg-bg-base px-3 py-2 text-sm outline-none focus:border-accent-primary md:col-span-2"
              placeholder="https://example.com/source-registry.json"
            />
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              disabled={registryBusy}
              onClick={() => void addRegistry()}
              className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse disabled:opacity-60"
            >
              Add Registry
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                void loadDiscover(discoverQuery, { refresh: true })
              }
              className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-base px-4 py-2 text-sm font-semibold disabled:opacity-60"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </div>

          <div className="mt-4 space-y-2">
            {registries.length === 0 ? (
              <p className="text-xs text-text-muted">No registry configured.</p>
            ) : (
              registries.map((registry) => (
                <div
                  key={registry.registry_id}
                  className="flex items-center justify-between rounded-xl border border-border bg-bg-base px-3 py-2"
                >
                  <div>
                    <p className="text-sm font-semibold text-text-primary">
                      {registry.name}
                    </p>
                    <p className="text-xs text-text-muted">{registry.url}</p>
                  </div>
                  {registry.builtin ? (
                    <span className="text-xs text-text-muted">Built-in</span>
                  ) : (
                    <button
                      type="button"
                      disabled={registryBusy}
                      onClick={() => void removeRegistry(registry.registry_id)}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-surface px-2.5 py-1 text-[11px] font-semibold disabled:opacity-60"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        <section className="mb-6 rounded-2xl border border-border bg-bg-surface/95 p-6 shadow-xl">
          <p className="text-base font-bold text-text-primary">
            Search sources
          </p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-text-muted" />
              <input
                value={discoverQuery}
                onChange={(e) => setDiscoverQuery(e.target.value)}
                className="w-full rounded-xl border border-border bg-bg-base py-2 pl-9 pr-3 text-sm outline-none focus:border-accent-primary"
                placeholder="Search by source name/type/domain"
              />
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadDiscover(discoverQuery)}
              className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse disabled:opacity-60"
            >
              Search
            </button>
          </div>
        </section>

        <section className="mb-6 rounded-2xl border border-border bg-bg-surface/95 p-6 shadow-xl">
          <p className="text-base font-bold text-text-primary">Search books</p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-text-muted" />
              <input
                value={bookQuery}
                onChange={(e) => setBookQuery(e.target.value)}
                className="w-full rounded-xl border border-border bg-bg-base py-2 pl-9 pr-3 text-sm outline-none focus:border-accent-primary"
                placeholder="Search subscribed source books"
              />
            </div>
            <button
              type="button"
              disabled={bookSearching}
              onClick={() => void searchBooks()}
              className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse disabled:opacity-60"
            >
              {bookSearching ? "Searching..." : "Search"}
            </button>
          </div>
          {bookHits.length > 0 ? (
            <div className="mt-4 space-y-2">
              {bookHits.map((hit) => (
                <div
                  key={`${hit.source_id}:${hit.book.book_id}`}
                  className="rounded-xl border border-border bg-bg-base px-3 py-2"
                >
                  <p className="text-sm font-semibold text-text-primary">
                    {hit.book.title}
                  </p>
                  <p className="text-xs text-text-muted">
                    {hit.source_name} · {hit.book.media_type || "resource"}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        {loading ? (
          <div className="flex min-h-[240px] items-center justify-center rounded-2xl border border-border-subtle bg-bg-surface/95">
            <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
          </div>
        ) : (
          <section className="space-y-4">
            {items.map((item) => {
              const busy = busyId === item.source_definition_id;
              const subscribed = Boolean(item.subscribed);
              const subscribedSources = Array.isArray(item.subscribed_sources)
                ? item.subscribed_sources
                : [];
              return (
                <article
                  key={item.source_definition_id}
                  className="rounded-2xl border border-border bg-bg-surface/95 p-5 shadow-xl"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-lg font-bold text-text-primary">
                        {item.name}
                      </p>
                      <p className="mt-1 text-sm text-text-muted">
                        {item.description || item.source_definition_id}
                      </p>
                      <p className="mt-1 text-[11px] uppercase tracking-wide text-text-muted">
                        {item.resource_domain || "reading"} ·{" "}
                        {item.connector_type || item.source_type || "source"}
                      </p>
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
                            onClick={() => void unsubscribe(source.source_id)}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-bg-surface px-2.5 py-1 text-[11px] font-semibold disabled:opacity-60"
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
                </article>
              );
            })}

            {items.length === 0 ? (
              <p className="text-sm text-text-muted">
                No source template found for current query.
              </p>
            ) : null}

            {featuredItems.length === 0 ? null : (
              <p className="text-xs text-text-muted">
                Built-in GitHub source template is available by default.
              </p>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
