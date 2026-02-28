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
  capabilities?: string[];
};

type SourceItem = {
  id: string;
  plugin_key: string;
  plugin_version_pinned: string;
  display_name: string;
  status: "draft" | "testing" | "active" | "degraded" | "disabled";
  health?: Record<string, unknown>;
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
  const [busyPluginKey, setBusyPluginKey] = useState<string | null>(null);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [sources, setSources] = useState<SourceItem[]>([]);

  const [newSourceName, setNewSourceName] = useState(
    "Economist EPUBs (GitHub)",
  );
  const [newTreeUrl, setNewTreeUrl] = useState(defaultGithubTree);

  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(
    null,
  );
  const [items, setItems] = useState<ContentItem[]>([]);
  const [previewBundle, setPreviewBundle] = useState<ResolvedBundle | null>(
    null,
  );
  const [browseLoading, setBrowseLoading] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [discover, sourceList] = await Promise.all([
        apiGet<{ plugins: PluginItem[] }>("/api/plugins/discover"),
        apiGet<{ items: SourceItem[] }>("/api/sources"),
      ]);
      setPlugins(Array.isArray(discover.plugins) ? discover.plugins : []);
      setSources(Array.isArray(sourceList.items) ? sourceList.items : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load plugins");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const githubPlugin = useMemo(
    () =>
      plugins.find(
        (item) => item.plugin_key === "builtin-github-epub-directory",
      ),
    [plugins],
  );

  const installPlugin = useCallback(
    async (pluginKey: string) => {
      setBusyPluginKey(pluginKey);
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
      if (!githubPlugin?.installed_version) {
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
  }, [githubPlugin?.installed_version, loadData, newSourceName, newTreeUrl]);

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
      } catch (e) {
        setError(e instanceof Error ? e.message : `Source ${action} failed`);
      } finally {
        setBusySourceId(null);
      }
    },
    [loadData],
  );

  const loadCollections = useCallback(async (sourceId: string) => {
    setBrowseLoading(true);
    setError(null);
    try {
      const data = await apiGet<{ collections: CollectionItem[] }>(
        `/api/sources/${encodeURIComponent(sourceId)}/collections`,
      );
      const nextCollections = Array.isArray(data.collections)
        ? data.collections
        : [];
      setCollections(nextCollections);
      const firstCollection = nextCollections[0]?.collection_id || null;
      setActiveCollectionId(firstCollection);
      if (firstCollection) {
        const itemData = await apiGet<{ items: ContentItem[] }>(
          `/api/sources/${encodeURIComponent(sourceId)}/items?collection_id=${encodeURIComponent(firstCollection)}`,
        );
        setItems(Array.isArray(itemData.items) ? itemData.items : []);
      } else {
        setItems([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Browse load failed");
      setCollections([]);
      setItems([]);
    } finally {
      setBrowseLoading(false);
    }
  }, []);

  const browseSource = useCallback(
    async (sourceId: string) => {
      setActiveSourceId(sourceId);
      setPreviewBundle(null);
      await loadCollections(sourceId);
    },
    [loadCollections],
  );

  const loadItemsForCollection = useCallback(
    async (sourceId: string, collectionId: string) => {
      setBrowseLoading(true);
      setError(null);
      try {
        const data = await apiGet<{ items: ContentItem[] }>(
          `/api/sources/${encodeURIComponent(sourceId)}/items?collection_id=${encodeURIComponent(collectionId)}`,
        );
        setActiveCollectionId(collectionId);
        setItems(Array.isArray(data.items) ? data.items : []);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Load items failed");
        setItems([]);
      } finally {
        setBrowseLoading(false);
      }
    },
    [],
  );

  const resolveItem = useCallback(
    async (sourceId: string, item: ContentItem) => {
      const payload = {
        item_id: item.item_id,
        resource: item.resource,
      };
      const result = await apiPost<{ bundle: ResolvedBundle }>(
        `/api/sources/${encodeURIComponent(sourceId)}/resolve`,
        payload,
      );
      return result.bundle;
    },
    [],
  );

  const previewItem = useCallback(
    async (sourceId: string, item: ContentItem) => {
      setBrowseLoading(true);
      setError(null);
      try {
        const bundle = await resolveItem(sourceId, item);
        setPreviewBundle(bundle);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Resolve failed");
      } finally {
        setBrowseLoading(false);
      }
    },
    [resolveItem],
  );

  const startStudy = useCallback(
    async (sourceId: string, item: ContentItem) => {
      setBrowseLoading(true);
      setError(null);
      try {
        const bundle = await resolveItem(sourceId, item);
        const key = `plugin-study:${sourceId}:${item.item_id}:${Date.now()}`;
        sessionStorage.setItem(key, JSON.stringify(bundle));
        navigate(`/sources/study?key=${encodeURIComponent(key)}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Start study failed");
      } finally {
        setBrowseLoading(false);
      }
    },
    [navigate, resolveItem],
  );

  const deleteSource = useCallback(
    async (sourceId: string) => {
      setBusySourceId(sourceId);
      setError(null);
      try {
        await apiDelete(`/api/sources/${encodeURIComponent(sourceId)}`);
        await loadData();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Source delete failed");
      } finally {
        setBusySourceId(null);
      }
    },
    [loadData],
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
          Plugin Sources
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-text-primary">
          Discover and manage content connectors
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-text-muted">
          Install plugins, create Source Instances, then test/activate/sync to
          make content available across Web, Desktop, and Mobile.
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
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_1fr]">
          <section className="rounded-3xl border border-border-default bg-bg-elevated p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-text-primary">Discover</h2>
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
                const busy = busyPluginKey === plugin.plugin_key;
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
                        <p className="mt-2 text-[11px] text-text-muted">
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
                            disabled={busy}
                            onClick={() =>
                              void installPlugin(plugin.plugin_key)
                            }
                            className="inline-flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1.5 text-xs font-semibold text-text-inverse disabled:opacity-60"
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : null}
                            Install
                          </button>
                        )}
                        {installed ? (
                          <button
                            type="button"
                            disabled={
                              busyPluginKey === `uninstall:${plugin.plugin_key}`
                            }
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
          </section>

          <section className="space-y-6">
            <div className="rounded-3xl border border-border-default bg-bg-elevated p-6">
              <h2 className="mb-3 text-lg font-bold text-text-primary">
                Quick Add: GitHub EPUB Source
              </h2>
              <p className="mb-3 text-xs text-text-muted">
                Pre-filled with your shared source.
              </p>
              <div className="space-y-3">
                <input
                  value={newSourceName}
                  onChange={(event) => setNewSourceName(event.target.value)}
                  className="w-full rounded-xl border border-border-default bg-bg-surface px-3 py-2 text-sm text-text-primary"
                  placeholder="Source display name"
                />
                <textarea
                  value={newTreeUrl}
                  onChange={(event) => setNewTreeUrl(event.target.value)}
                  className="h-24 w-full rounded-xl border border-border-default bg-bg-surface px-3 py-2 text-xs text-text-primary"
                  placeholder="GitHub tree URL"
                />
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
                    !githubPlugin?.installed_version
                  }
                  onClick={() => void createGithubSource()}
                  className="inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-base px-4 py-2 text-xs font-semibold text-text-secondary disabled:opacity-50"
                >
                  Create Only (Advanced)
                </button>
              </div>
            </div>

            <div className="rounded-3xl border border-border-default bg-bg-elevated p-6">
              <h2 className="mb-3 text-lg font-bold text-text-primary">
                Your Source Instances
              </h2>
              <div className="space-y-3">
                {sources.length === 0 ? (
                  <p className="text-sm text-text-muted">
                    No sources yet. Install a plugin and create one.
                  </p>
                ) : (
                  sources.map((source) => {
                    const isBusy = busySourceId === source.id;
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
                            onClick={() => void browseSource(source.id)}
                            className="rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary disabled:opacity-60"
                          >
                            Browse
                          </button>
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
                            Sync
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
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="rounded-3xl border border-border-default bg-bg-elevated p-6">
              <h2 className="mb-3 text-lg font-bold text-text-primary">
                Browse and Study
              </h2>
              {!activeSourceId ? (
                <p className="text-sm text-text-muted">
                  Pick a source and click Browse to see collections and study
                  items.
                </p>
              ) : (
                <div className="space-y-4">
                  <p className="text-xs text-text-muted">
                    source: {activeSourceId}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {collections.map((collection) => (
                      <button
                        key={collection.collection_id}
                        type="button"
                        onClick={() =>
                          void loadItemsForCollection(
                            activeSourceId,
                            collection.collection_id,
                          )
                        }
                        className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                          activeCollectionId === collection.collection_id
                            ? "border-accent-primary bg-accent-primary text-text-inverse"
                            : "border-border-default bg-bg-base text-text-secondary"
                        }`}
                      >
                        {collection.title}
                      </button>
                    ))}
                  </div>

                  {browseLoading ? (
                    <div className="inline-flex items-center gap-2 text-xs text-text-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading content...
                    </div>
                  ) : null}

                  <div className="space-y-2">
                    {items.map((item) => (
                      <div
                        key={item.item_id}
                        className="rounded-xl border border-border-default bg-bg-surface p-3"
                      >
                        <p className="text-sm font-semibold text-text-primary">
                          {item.title}
                        </p>
                        <p className="text-[11px] text-text-muted">
                          {item.item_id}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void previewItem(activeSourceId, item)
                            }
                            className="rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold text-text-secondary"
                          >
                            Preview
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void startStudy(activeSourceId, item)
                            }
                            className="inline-flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1 text-xs font-semibold text-text-inverse"
                          >
                            <BookOpen className="h-3.5 w-3.5" />
                            Start Study
                          </button>
                        </div>
                      </div>
                    ))}
                    {items.length === 0 && !browseLoading ? (
                      <p className="text-xs text-text-muted">
                        No items in this collection yet.
                      </p>
                    ) : null}
                  </div>

                  {previewBundle ? (
                    <div className="rounded-xl border border-border-default bg-bg-surface p-3">
                      <p className="text-sm font-semibold text-text-primary">
                        Preview: {previewBundle.title}
                      </p>
                      <p className="mt-1 line-clamp-4 text-xs text-text-secondary">
                        {previewBundle.full_text ||
                          `${previewBundle.blocks?.length || 0} blocks resolved.`}
                      </p>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
