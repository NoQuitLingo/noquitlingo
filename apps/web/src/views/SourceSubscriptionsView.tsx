import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import {
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@nce/api";
import AppTopNav from "../components/layout/AppTopNav";

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const [subscriptions, setSubscriptions] = useState<SourceSubscriptionItem[]>(
    [],
  );
  const [discoverItems, setDiscoverItems] = useState<SourceDiscoverItem[]>([]);
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [shelfItems, setShelfItems] = useState<SourceShelfItem[]>([]);
  const [downloads, setDownloads] = useState<SourceDownloadItem[]>([]);
  const [startingDownloadItemIds, setStartingDownloadItemIds] = useState<
    Set<number>
  >(new Set());
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const activeSub = useMemo(
    () =>
      subscriptions.find((item) => item.subscription_id === activeSubId) ??
      null,
    [activeSubId, subscriptions],
  );

  const downloadByItemId = useMemo(() => {
    const rank = (status: string) => {
      switch (status) {
        case "downloading":
          return 6;
        case "queued":
          return 5;
        case "completed":
          return 4;
        case "missing":
          return 3;
        case "failed":
          return 2;
        case "deleted":
          return 1;
        default:
          return 0;
      }
    };

    const map = new Map<number, SourceDownloadItem>();
    for (const item of downloads) {
      const existing = map.get(item.item_db_id);
      if (!existing || rank(item.status) > rank(existing.status)) {
        map.set(item.item_db_id, item);
      }
    }
    return map;
  }, [downloads]);

  const getStatusTone = (status: string) => {
    if (status === "completed") {
      return "border-semantic-success/40 bg-semantic-success/10 text-semantic-success";
    }
    if (status === "downloading" || status === "queued") {
      return "border-accent-primary/40 bg-accent-primary/10 text-accent-primary";
    }
    if (status === "failed" || status === "missing") {
      return "border-semantic-warning/40 bg-semantic-warning/10 text-semantic-warning";
    }
    return "border-border-default bg-bg-surface text-text-secondary";
  };

  const getBookAccent = (seed: string) => {
    const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const variants = [
      "from-amber-700 to-orange-500",
      "from-sky-700 to-cyan-500",
      "from-emerald-700 to-teal-500",
      "from-rose-700 to-red-500",
      "from-indigo-700 to-blue-500",
    ];
    return variants[n % variants.length];
  };

  const getBookMonogram = (title: string) => {
    const words = title.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return "BK";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
  };

  const loadSubscriptions = async () => {
    const data = await sourcesApi.listSubscriptions();
    const items = Array.isArray(data.items) ? data.items : [];
    setSubscriptions(items);
    if (items.length > 0) {
      setActiveSubId((prev) => prev ?? items[0].subscription_id);
      setDiscoverItems([]);
      return;
    }

    const discover = await sourcesApi.discoverSources();
    setDiscoverItems(Array.isArray(discover.items) ? discover.items : []);
    setActiveSubId(null);
    setShelfItems([]);
  };

  const loadShelf = async (subscriptionId: number) => {
    const data = await sourcesApi.getShelf(subscriptionId);
    setShelfItems(Array.isArray(data.items) ? data.items : []);
  };

  const loadDownloads = async () => {
    const data = await sourcesApi.listDownloads();
    setDownloads(Array.isArray(data.items) ? data.items : []);
  };

  useEffect(() => {
    void (async () => {
      setLoading(true);
      setMessage(null);
      try {
        await loadSubscriptions();
        await loadDownloads();
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Failed to load sources.",
        );
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (!activeSubId) return;
    void (async () => {
      try {
        await loadShelf(activeSubId);
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Failed to load shelf.",
        );
      }
    })();
  }, [activeSubId]);

  const handleSubscribe = async (sourceId: string) => {
    setLoading(true);
    setMessage(null);
    try {
      await sourcesApi.createSubscription(sourceId);
      await loadSubscriptions();
      await loadDownloads();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Subscribe failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleRefresh = async () => {
    if (!activeSubId) return;
    setLoading(true);
    setMessage(null);
    try {
      await sourcesApi.refreshShelf(activeSubId);
      await loadShelf(activeSubId);
      await loadDownloads();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Refresh failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleOpen = async (itemDbId: number, mode: string) => {
    try {
      const data = await sourcesApi.openItem(itemDbId, mode);
      const query = new URLSearchParams(data.query ?? {}).toString();
      navigate(query ? `${data.path}?${query}` : data.path);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Failed to open mode.",
      );
    }
  };

  const handleDownload = (itemDbId: number) => {
    if (startingDownloadItemIds.has(itemDbId)) return;

    setStartingDownloadItemIds((prev) => new Set(prev).add(itemDbId));
    setMessage(null);

    const pollTimer = window.setInterval(() => {
      void loadDownloads();
    }, 1200);

    void sourcesApi
      .startDownload(itemDbId)
      .then(async () => {
        await loadDownloads();
      })
      .catch((error: unknown) => {
        setMessage(
          error instanceof Error ? error.message : "Failed to start download.",
        );
      })
      .finally(() => {
        window.clearInterval(pollTimer);
        setStartingDownloadItemIds((prev) => {
          const next = new Set(prev);
          next.delete(itemDbId);
          return next;
        });
      });
  };

  const handleUnsubscribe = async () => {
    if (!activeSubId) return;
    setLoading(true);
    setMessage(null);
    try {
      await sourcesApi.deleteSubscription(activeSubId);
      await loadSubscriptions();
      await loadDownloads();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Unsubscribe failed.",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyDownload = async (downloadId: number) => {
    try {
      await sourcesApi.verifyDownload(downloadId, true);
      await loadDownloads();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Verify failed.");
    }
  };

  const handleDeleteDownload = async (downloadId: number) => {
    try {
      await sourcesApi.deleteDownload(downloadId);
      await loadDownloads();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Delete download failed.",
      );
    }
  };

  if (loading && subscriptions.length === 0 && discoverItems.length === 0) {
    return (
      <div>
        <AppTopNav activeTab="library" />
        <div className="relative min-h-screen overflow-hidden bg-bg-base font-sans text-text-primary">
          <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
          <div className="fixed inset-0 opacity-30 pointer-events-none">
            <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
            <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
          </div>
          <div className="relative z-10 flex min-h-screen items-center justify-center text-text-muted">
            Loading sources...
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <AppTopNav activeTab="library" />
      <div className="relative min-h-screen overflow-hidden bg-bg-base font-sans text-text-primary">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <div className="relative z-10 mx-auto w-full max-w-6xl p-6 md:p-12 pb-20">
          <div className="mb-6 flex items-center justify-between gap-4">
            <div>
              <h1 className="text-4xl font-serif font-bold tracking-tight text-text-primary md:text-5xl">
                Source Library
              </h1>
              <p className="mt-2 text-sm text-text-muted">
                Switch source, refresh shelf, and open learning modes.
              </p>
              {activeSub ? (
                <p className="mt-1 text-xs text-text-muted">
                  {shelfItems.length} items in current source
                </p>
              ) : null}
            </div>
            {activeSub ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleUnsubscribe()}
                  className="rounded-full border border-border bg-bg-surface px-4 py-2 text-sm font-semibold text-text-secondary"
                  disabled={loading}
                >
                  Unsubscribe
                </button>
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  className="rounded-full border border-accent-primary/40 bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-lg shadow-accent-primary/20"
                  disabled={loading}
                >
                  Refresh Shelf
                </button>
              </div>
            ) : null}
          </div>

          {message ? (
            <div className="mb-4 rounded-xl border border-border bg-bg-surface/95 px-4 py-3 text-sm text-text-muted shadow-lg backdrop-blur-xl">
              {message}
            </div>
          ) : null}

          {subscriptions.length > 0 ? (
            <>
              <div className="mb-5 rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Active Source
                </label>
                <select
                  value={activeSubId ?? ""}
                  onChange={(event) =>
                    setActiveSubId(Number(event.target.value))
                  }
                  className="w-full rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm text-text-primary"
                >
                  {subscriptions.map((sub) => (
                    <option
                      key={sub.subscription_id}
                      value={sub.subscription_id}
                    >
                      {sub.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {shelfItems.map((item) => {
                  const entries = Object.entries(item.mode_capabilities ?? {});
                  const nativeModes = entries
                    .filter(([, capability]) => capability === "native")
                    .map(([mode]) => mode);
                  const primaryNativeMode = nativeModes[0] ?? null;
                  const download =
                    downloadByItemId.get(item.item_db_id) ?? null;
                  const isStarting = startingDownloadItemIds.has(
                    item.item_db_id,
                  );
                  const isDownloading =
                    isStarting ||
                    download?.status === "downloading" ||
                    download?.status === "queued";
                  return (
                    <div
                      key={item.item_db_id}
                      className="group relative flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl transition-all hover:border-accent-primary/30"
                    >
                      <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-accent-primary/0 via-accent-primary/30 to-accent-primary/0 opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
                      <div className="flex flex-col gap-4">
                        <div className="shrink-0">
                          <div
                            className={`relative h-32 w-24 overflow-hidden rounded-md border border-border bg-gradient-to-br ${getBookAccent(
                              item.title,
                            )} p-2 text-text-inverse shadow-sm`}
                          >
                            <div className="absolute inset-y-0 left-0 w-2 bg-black/25" />
                            <div className="mt-2 flex h-full flex-col justify-between pl-2">
                              <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-white/80">
                                Book
                              </span>
                              <span className="pb-1 text-lg font-bold leading-none text-white">
                                {getBookMonogram(item.title)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-start gap-2">
                            <h3 className="truncate text-base font-semibold text-text-primary">
                              {item.title}
                            </h3>
                            {download ? (
                              <span
                                className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${getStatusTone(download.status)}`}
                              >
                                {download.status}
                              </span>
                            ) : null}
                          </div>

                          {item.summary ? (
                            <p className="mt-1 line-clamp-2 text-sm text-text-muted">
                              {item.summary}
                            </p>
                          ) : null}

                          <div className="mt-2 flex flex-wrap gap-2">
                            {entries.map(([mode, capability]) => (
                              <button
                                key={`${item.item_db_id}-${mode}`}
                                type="button"
                                disabled={capability === "unsupported"}
                                onClick={() =>
                                  void handleOpen(item.item_db_id, mode)
                                }
                                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                                  capability === "unsupported"
                                    ? "cursor-not-allowed border-border-default text-text-muted"
                                    : capability === "derivable"
                                      ? "border-semantic-warning/50 bg-semantic-warning/10 text-semantic-warning"
                                      : "border-accent-primary/50 bg-accent-primary/10 text-accent-primary"
                                }`}
                              >
                                {mode}
                              </button>
                            ))}
                          </div>

                          {download?.total_bytes && download.total_bytes > 0 ? (
                            <div className="mt-2 h-1.5 w-full max-w-xl overflow-hidden rounded-full bg-bg-base">
                              <div
                                className="h-full rounded-full bg-accent-primary transition-all"
                                style={{
                                  width: `${Math.min(
                                    100,
                                    Math.max(
                                      0,
                                      (download.progress_bytes /
                                        download.total_bytes) *
                                        100,
                                    ),
                                  )}%`,
                                }}
                              />
                            </div>
                          ) : null}

                          <p className="mt-2 text-xs text-text-muted">
                            {isStarting
                              ? "starting download..."
                              : download
                                ? `${download.status} • ${download.progress_bytes}${
                                    download.total_bytes
                                      ? ` / ${download.total_bytes}`
                                      : ""
                                  }`
                                : "Not downloaded yet."}
                          </p>
                          {download?.last_error ? (
                            <p className="mt-1 text-xs text-semantic-warning">
                              {download.last_error}
                            </p>
                          ) : null}
                        </div>

                        <div className="mt-auto flex flex-wrap items-center gap-2">
                          {primaryNativeMode ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDownload(item.item_db_id)
                              }
                              disabled={isDownloading}
                              className="rounded-full border border-accent-primary/50 bg-accent-primary/10 px-3 py-1 text-xs font-semibold text-accent-primary"
                            >
                              {isDownloading ? (
                                <span className="inline-flex items-center gap-1">
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  Downloading...
                                </span>
                              ) : download?.status === "completed" ? (
                                "Re-download"
                              ) : (
                                "Download"
                              )}
                            </button>
                          ) : null}
                          {download ? (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleVerifyDownload(
                                    download.download_id,
                                  )
                                }
                                className="rounded-full border border-border-default px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
                              >
                                Verify
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleDeleteDownload(
                                    download.download_id,
                                  )
                                }
                                className="rounded-full border border-border-default px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
                              >
                                Remove
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="rounded-2xl border border-border bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl">
              <h2 className="text-lg font-semibold text-text-primary">
                Discover Sources
              </h2>
              <p className="mt-1 text-sm text-text-muted">
                No subscriptions yet. Subscribe a source to start.
              </p>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                {discoverItems.map((item) => (
                  <div
                    key={item.source_id}
                    className="rounded-xl border border-border bg-bg-elevated p-4"
                  >
                    <p className="font-semibold text-text-primary">
                      {item.title}
                    </p>
                    {item.summary ? (
                      <p className="mt-1 text-sm text-text-muted">
                        {item.summary}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void handleSubscribe(item.source_id)}
                      className="mt-3 rounded-full bg-accent-primary px-3 py-1.5 text-xs font-semibold text-text-inverse"
                    >
                      Subscribe
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
