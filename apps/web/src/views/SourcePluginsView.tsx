import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Loader2,
  Plug,
  RefreshCw,
  Server,
} from "lucide-react";

import { apiDelete, apiGet, apiPost } from "../api/auth";

type PluginItem = {
  plugin_key: string;
  name: string;
  description?: string;
  installed_version?: string;
  latest_release?: { version: string };
};

type SourceItem = {
  id: string;
  plugin_key: string;
  plugin_version_pinned: string;
  display_name: string;
  status: "draft" | "testing" | "active" | "degraded" | "disabled";
};

type CollectionItem = {
  collection_id: string;
  title: string;
};

type ContentItem = {
  item_id: string;
  title: string;
  kind: string;
  resource?: Record<string, unknown>;
};

type ResolvedBundle = {
  id: string;
  title: string;
  source_type: string;
  blocks?: Array<Record<string, unknown>>;
  full_text?: string;
};

const defaultGithubTree =
  "https://github.com/hehonghui/awesome-english-ebooks/tree/master/01_economist";

export default function SourcePluginsView() {
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyPluginKey, setBusyPluginKey] = useState<string | null>(null);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [preparingItemKey, setPreparingItemKey] = useState<string | null>(null);

  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [sources, setSources] = useState<SourceItem[]>([]);

  const [newSourceName, setNewSourceName] = useState(
    "Economist EPUBs (GitHub)",
  );
  const [newTreeUrl, setNewTreeUrl] = useState(defaultGithubTree);

  const [collectionsBySource, setCollectionsBySource] = useState<
    Record<string, CollectionItem[]>
  >({});
  const [selectedCollectionBySource, setSelectedCollectionBySource] = useState<
    Record<string, string | null>
  >({});
  const [itemsBySource, setItemsBySource] = useState<
    Record<string, ContentItem[]>
  >({});
  const [loadingBySource, setLoadingBySource] = useState<
    Record<string, boolean>
  >({});

  const githubPluginInstalled = useMemo(
    () =>
      plugins.some(
        (item) =>
          item.plugin_key === "builtin-github-epub-directory" &&
          Boolean(item.installed_version),
      ),
    [plugins],
  );

  const fetchSourceCollections = useCallback(async (sourceId: string) => {
    const data = await apiGet<{ collections: CollectionItem[] }>(
      `/api/sources/${encodeURIComponent(sourceId)}/collections`,
    );
    return Array.isArray(data.collections) ? data.collections : [];
  }, []);

  const fetchSourceItems = useCallback(
    async (sourceId: string, collectionId: string | null) => {
      if (!collectionId) return [] as ContentItem[];
      const data = await apiGet<{ items: ContentItem[] }>(
        `/api/sources/${encodeURIComponent(sourceId)}/items?collection_id=${encodeURIComponent(collectionId)}`,
      );
      return Array.isArray(data.items) ? data.items : [];
    },
    [],
  );

  const refreshSourceContent = useCallback(
    async (sourceId: string, forceCollectionId?: string | null) => {
      setLoadingBySource((prev) => ({ ...prev, [sourceId]: true }));
      try {
        const collections = await fetchSourceCollections(sourceId);
        const selected =
          forceCollectionId ??
          selectedCollectionBySource[sourceId] ??
          collections[0]?.collection_id ??
          null;

        const items = await fetchSourceItems(sourceId, selected);

        setCollectionsBySource((prev) => ({
          ...prev,
          [sourceId]: collections,
        }));
        setSelectedCollectionBySource((prev) => ({
          ...prev,
          [sourceId]: selected,
        }));
        setItemsBySource((prev) => ({ ...prev, [sourceId]: items }));
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Failed to load source content",
        );
      } finally {
        setLoadingBySource((prev) => ({ ...prev, [sourceId]: false }));
      }
    },
    [fetchSourceCollections, fetchSourceItems, selectedCollectionBySource],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [discover, sourceList] = await Promise.all([
        apiGet<{ plugins: PluginItem[] }>("/api/plugins/discover"),
        apiGet<{ items: SourceItem[] }>("/api/sources"),
      ]);
      const nextPlugins = Array.isArray(discover.plugins)
        ? discover.plugins
        : [];
      const nextSources = Array.isArray(sourceList.items)
        ? sourceList.items
        : [];
      setPlugins(nextPlugins);
      setSources(nextSources);

      await Promise.all(
        nextSources.map((source) => refreshSourceContent(source.id)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sources");
    } finally {
      setLoading(false);
    }
  }, [refreshSourceContent]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const installPlugin = useCallback(
    async (pluginKey: string) => {
      setBusyPluginKey(`install:${pluginKey}`);
      setError(null);
      try {
        await apiPost("/api/plugins/install", { plugin_key: pluginKey });
        await loadData();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Install failed");
      } finally {
        setBusyPluginKey(null);
      }
    },
    [loadData],
  );

  const uninstallPlugin = useCallback(
    async (pluginKey: string) => {
      setBusyPluginKey(`uninstall:${pluginKey}`);
      setError(null);
      try {
        await apiDelete(`/api/plugins/${encodeURIComponent(pluginKey)}`);
        await loadData();
      } catch (e) {
        setError(
          e instanceof Error
            ? e.message
            : "Plugin uninstall failed. Delete source instances first.",
        );
      } finally {
        setBusyPluginKey(null);
      }
    },
    [loadData],
  );

  const createGithubSource = useCallback(async () => {
    setBusyPluginKey("create-source");
    setError(null);
    try {
      await apiPost("/api/sources", {
        plugin_key: "builtin-github-epub-directory",
        display_name: newSourceName.trim() || "GitHub EPUB Source",
        config: { tree_url: newTreeUrl.trim() },
      });
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Source creation failed");
    } finally {
      setBusyPluginKey(null);
    }
  }, [loadData, newSourceName, newTreeUrl]);

  const quickSetupGithub = useCallback(async () => {
    setBusyPluginKey("quick-setup");
    setError(null);
    try {
      if (!githubPluginInstalled) {
        await apiPost("/api/plugins/install", {
          plugin_key: "builtin-github-epub-directory",
        });
      }

      const created = (await apiPost("/api/sources", {
        plugin_key: "builtin-github-epub-directory",
        display_name: newSourceName.trim() || "GitHub EPUB Source",
        config: { tree_url: newTreeUrl.trim() },
      })) as SourceItem;

      await apiPost(`/api/sources/${encodeURIComponent(created.id)}/test`, {});
      await apiPost(
        `/api/sources/${encodeURIComponent(created.id)}/activate`,
        {},
      );
      await apiPost(`/api/sources/${encodeURIComponent(created.id)}/sync`, {});

      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Quick setup failed");
    } finally {
      setBusyPluginKey(null);
    }
  }, [githubPluginInstalled, loadData, newSourceName, newTreeUrl]);

  const runSourceAction = useCallback(
    async (
      sourceId: string,
      action: "test" | "activate" | "disable" | "sync",
    ) => {
      setBusySourceId(sourceId);
      setError(null);
      try {
        await apiPost(
          `/api/sources/${encodeURIComponent(sourceId)}/${action}`,
          {},
        );
        await loadData();
        if (action === "sync") {
          await refreshSourceContent(sourceId);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : `Source ${action} failed`);
      } finally {
        setBusySourceId(null);
      }
    },
    [loadData, refreshSourceContent],
  );

  const deleteSource = useCallback(
    async (sourceId: string) => {
      setBusySourceId(sourceId);
      setError(null);
      try {
        await apiDelete(`/api/sources/${encodeURIComponent(sourceId)}`);
        setCollectionsBySource((prev) => {
          const { [sourceId]: _, ...rest } = prev;
          return rest;
        });
        setSelectedCollectionBySource((prev) => {
          const { [sourceId]: _, ...rest } = prev;
          return rest;
        });
        setItemsBySource((prev) => {
          const { [sourceId]: _, ...rest } = prev;
          return rest;
        });
        await loadData();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Source delete failed");
      } finally {
        setBusySourceId(null);
      }
    },
    [loadData],
  );

  const changeCollection = useCallback(
    async (sourceId: string, collectionId: string) => {
      setSelectedCollectionBySource((prev) => ({
        ...prev,
        [sourceId]: collectionId,
      }));
      setLoadingBySource((prev) => ({ ...prev, [sourceId]: true }));
      setError(null);
      try {
        const items = await fetchSourceItems(sourceId, collectionId);
        setItemsBySource((prev) => ({ ...prev, [sourceId]: items }));
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Failed to switch collection",
        );
      } finally {
        setLoadingBySource((prev) => ({ ...prev, [sourceId]: false }));
      }
    },
    [fetchSourceItems],
  );

  const resolveItem = useCallback(
    async (sourceId: string, item: ContentItem) => {
      const result = await apiPost<{ bundle: ResolvedBundle }>(
        `/api/sources/${encodeURIComponent(sourceId)}/resolve`,
        { item_id: item.item_id, resource: item.resource },
      );
      return result.bundle;
    },
    [],
  );

  const startStudy = useCallback(
    async (sourceId: string, item: ContentItem) => {
      if (!item.resource) {
        setError("This item cannot be prepared yet (resource missing).");
        return;
      }

      const itemKey = `${sourceId}:${item.item_id}`;
      setPreparingItemKey(itemKey);
      setError(null);
      try {
        const bundle = await resolveItem(sourceId, item);
        const hasBlocks =
          Array.isArray(bundle.blocks) && bundle.blocks.length > 0;
        const hasText = Boolean((bundle.full_text || "").trim());
        if (!hasBlocks && !hasText) {
          setError(
            "Content was prepared but returned empty result. Please try another item.",
          );
          return;
        }

        const key = `plugin-study:${sourceId}:${item.item_id}:${Date.now()}`;
        sessionStorage.setItem(key, JSON.stringify(bundle));
        navigate(`/sources/study?key=${encodeURIComponent(key)}`);
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Failed to prepare study content",
        );
      } finally {
        setPreparingItemKey(null);
      }
    },
    [navigate, resolveItem],
  );

  return (
    <main className="mx-auto w-full max-w-6xl px-5 pb-16 pt-8 lg:px-10">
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
          <Plug className="h-3.5 w-3.5" />
          Sources
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-text-primary">
          Connect sources and start study
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-text-muted">
          One-click setup installs, connects, tests, syncs, and shows items
          directly.
        </p>
      </header>

      {error ? (
        <div className="mb-6 rounded-2xl border border-semantic-danger bg-semantic-danger-container p-4 text-sm text-semantic-danger">
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="flex min-h-[280px] items-center justify-center rounded-3xl border border-border-default bg-bg-elevated">
          <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.1fr_1fr]">
          <section className="space-y-6">
            <div className="rounded-3xl border border-border-default bg-bg-elevated p-6">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-lg font-bold text-text-primary">
                  Discover Sources
                </h2>
                <button
                  type="button"
                  onClick={() => void loadData()}
                  className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-3 py-1 text-xs font-semibold text-text-secondary"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
              </div>
              <div className="space-y-3">
                {plugins.map((plugin) => {
                  const installed = Boolean(plugin.installed_version);
                  const installBusy =
                    busyPluginKey === `install:${plugin.plugin_key}`;
                  const uninstallBusy =
                    busyPluginKey === `uninstall:${plugin.plugin_key}`;
                  return (
                    <div
                      key={plugin.plugin_key}
                      className="rounded-2xl border border-border-default bg-bg-surface p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-semibold text-text-primary">
                            {plugin.name}
                          </p>
                          <p className="mt-1 text-xs text-text-muted">
                            {plugin.description || plugin.plugin_key}
                          </p>
                          <p className="mt-1 text-[11px] text-text-muted">
                            latest: {plugin.latest_release?.version || "n/a"}
                          </p>
                        </div>
                        <div className="flex flex-col items-end gap-2">
                          {installed ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-semantic-success-container px-2.5 py-1 text-[11px] font-semibold text-semantic-success">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {plugin.installed_version}
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={installBusy}
                              onClick={() =>
                                void installPlugin(plugin.plugin_key)
                              }
                              className="inline-flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1.5 text-xs font-semibold text-text-inverse disabled:opacity-60"
                            >
                              {installBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : null}
                              Connect
                            </button>
                          )}
                          {installed ? (
                            <button
                              type="button"
                              disabled={uninstallBusy}
                              onClick={() =>
                                void uninstallPlugin(plugin.plugin_key)
                              }
                              className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 text-[11px] font-semibold text-text-muted disabled:opacity-60"
                            >
                              Uninstall
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-3xl border border-border-default bg-bg-elevated p-6">
              <h2 className="mb-3 text-lg font-bold text-text-primary">
                Quick Connect: GitHub EPUB
              </h2>
              <p className="mb-3 text-xs text-text-muted">
                Uses your default Economist source and auto-prepares for study.
              </p>
              <div className="space-y-3">
                <input
                  value={newSourceName}
                  onChange={(event) => setNewSourceName(event.target.value)}
                  className="w-full rounded-xl border border-border-default bg-bg-surface px-3 py-2 text-sm text-text-primary"
                  placeholder="Source name"
                />
                <textarea
                  value={newTreeUrl}
                  onChange={(event) => setNewTreeUrl(event.target.value)}
                  className="h-24 w-full rounded-xl border border-border-default bg-bg-surface px-3 py-2 text-xs text-text-primary"
                  placeholder="GitHub tree URL"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyPluginKey === "quick-setup"}
                    onClick={() => void quickSetupGithub()}
                    className="inline-flex items-center gap-2 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse disabled:opacity-50"
                  >
                    {busyPluginKey === "quick-setup" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Server className="h-4 w-4" />
                    )}
                    Install & Create (One Click)
                  </button>
                  <button
                    type="button"
                    disabled={
                      busyPluginKey === "create-source" ||
                      !githubPluginInstalled
                    }
                    onClick={() => void createGithubSource()}
                    className="rounded-full border border-border-default bg-bg-base px-4 py-2 text-xs font-semibold text-text-secondary disabled:opacity-50"
                  >
                    Create Only (Advanced)
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section>
            <div className="rounded-3xl border border-border-default bg-bg-elevated p-6">
              <h2 className="mb-3 text-lg font-bold text-text-primary">
                Connected Sources
              </h2>
              <div className="space-y-4">
                {sources.length === 0 ? (
                  <p className="text-sm text-text-muted">
                    No sources yet. Use one-click setup to get started.
                  </p>
                ) : (
                  sources.map((source) => {
                    const isBusy = busySourceId === source.id;
                    const sourceCollections =
                      collectionsBySource[source.id] || [];
                    const selectedCollection =
                      selectedCollectionBySource[source.id] || null;
                    const sourceItems = itemsBySource[source.id] || [];
                    const sourceLoading = Boolean(loadingBySource[source.id]);

                    return (
                      <div
                        key={source.id}
                        className="rounded-2xl border border-border-default bg-bg-surface p-4"
                      >
                        <p className="font-semibold text-text-primary">
                          {source.display_name}
                        </p>
                        <p className="mt-1 text-xs text-text-muted">
                          {source.plugin_key} · {source.status}
                        </p>

                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runSourceAction(source.id, "test")
                            }
                            className="rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary disabled:opacity-60"
                          >
                            Test
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runSourceAction(source.id, "activate")
                            }
                            className="rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary disabled:opacity-60"
                          >
                            Activate
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runSourceAction(source.id, "sync")
                            }
                            className="rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary disabled:opacity-60"
                          >
                            Refresh Content
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runSourceAction(source.id, "disable")
                            }
                            className="rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary disabled:opacity-60"
                          >
                            Disable
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void deleteSource(source.id)}
                            className="rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary disabled:opacity-60"
                          >
                            Delete
                          </button>
                        </div>

                        <div className="mt-4 rounded-xl border border-border-default bg-bg-base p-3">
                          {sourceLoading ? (
                            <div className="inline-flex items-center gap-2 text-xs text-text-muted">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Loading content...
                            </div>
                          ) : (
                            <>
                              <div className="mb-3 flex flex-wrap gap-2">
                                {sourceCollections.map((collection) => (
                                  <button
                                    key={collection.collection_id}
                                    type="button"
                                    onClick={() =>
                                      void changeCollection(
                                        source.id,
                                        collection.collection_id,
                                      )
                                    }
                                    className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${
                                      selectedCollection ===
                                      collection.collection_id
                                        ? "border-accent-primary bg-accent-primary text-text-inverse"
                                        : "border-border-default bg-bg-surface text-text-secondary"
                                    }`}
                                  >
                                    {collection.title}
                                  </button>
                                ))}
                                {sourceCollections.length === 0 ? (
                                  <p className="text-xs text-text-muted">
                                    No collections found. Click "Refresh
                                    Content".
                                  </p>
                                ) : null}
                              </div>

                              <div className="space-y-2">
                                {sourceItems.map((item) => {
                                  const itemKey = `${source.id}:${item.item_id}`;
                                  const preparing =
                                    preparingItemKey === itemKey;
                                  return (
                                    <div
                                      key={item.item_id}
                                      className="rounded-lg border border-border-default bg-bg-surface px-3 py-2"
                                    >
                                      <p className="text-sm font-semibold text-text-primary">
                                        {item.title}
                                      </p>
                                      <p className="text-[11px] text-text-muted">
                                        {item.item_id}
                                      </p>
                                      <div className="mt-2">
                                        <button
                                          type="button"
                                          disabled={preparing}
                                          onClick={() =>
                                            void startStudy(source.id, item)
                                          }
                                          className="inline-flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1 text-xs font-semibold text-text-inverse disabled:opacity-60"
                                        >
                                          {preparing ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          ) : (
                                            <BookOpen className="h-3.5 w-3.5" />
                                          )}
                                          {preparing
                                            ? "Preparing..."
                                            : "Start Study"}
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                                {sourceItems.length === 0 ? (
                                  <p className="text-xs text-text-muted">
                                    No items in this collection yet.
                                  </p>
                                ) : null}
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
