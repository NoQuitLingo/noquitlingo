import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@nce/api";

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const [subscriptions, setSubscriptions] = useState<SourceSubscriptionItem[]>(
    [],
  );
  const [discoverItems, setDiscoverItems] = useState<SourceDiscoverItem[]>([]);
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [shelfItems, setShelfItems] = useState<SourceShelfItem[]>([]);
  const [downloads, setDownloads] = useState<SourceDownloadItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const activeSub = useMemo(
    () =>
      subscriptions.find((item) => item.subscription_id === activeSubId) ??
      null,
    [activeSubId, subscriptions],
  );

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

  const handleDownload = async (itemDbId: number, mode: string) => {
    try {
      await sourcesApi.startDownload(itemDbId, mode);
      await loadDownloads();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Failed to start download.",
      );
    }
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
    return <div className="p-6 text-text-muted">Loading sources...</div>;
  }

  return (
    <div className="mx-auto w-full max-w-6xl p-6">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">
            Source Library
          </h1>
          <p className="text-sm text-text-muted">
            Switch source, refresh shelf, and open learning modes.
          </p>
        </div>
        {activeSub ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleUnsubscribe()}
              className="rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-secondary"
              disabled={loading}
            >
              Unsubscribe
            </button>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse"
              disabled={loading}
            >
              Refresh Shelf
            </button>
          </div>
        ) : null}
      </div>

      {message ? (
        <div className="mb-4 rounded-xl border border-border-default bg-bg-elevated px-4 py-3 text-sm text-text-muted">
          {message}
        </div>
      ) : null}

      {subscriptions.length > 0 ? (
        <>
          <div className="mb-5 rounded-2xl border border-border-default bg-bg-elevated p-4">
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-text-muted">
              Active Source
            </label>
            <select
              value={activeSubId ?? ""}
              onChange={(event) => setActiveSubId(Number(event.target.value))}
              className="w-full rounded-lg border border-border-default bg-bg-surface px-3 py-2 text-sm text-text-primary"
            >
              {subscriptions.map((sub) => (
                <option key={sub.subscription_id} value={sub.subscription_id}>
                  {sub.title}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {shelfItems.map((item) => {
              const entries = Object.entries(item.mode_capabilities ?? {});
              return (
                <div
                  key={item.item_db_id}
                  className="rounded-2xl border border-border-default bg-bg-elevated p-4"
                >
                  <h3 className="text-base font-semibold text-text-primary">
                    {item.title}
                  </h3>
                  {item.summary ? (
                    <p className="mt-1 line-clamp-2 text-sm text-text-muted">
                      {item.summary}
                    </p>
                  ) : null}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {entries.map(([mode, capability]) => (
                      <button
                        key={`${item.item_db_id}-${mode}`}
                        type="button"
                        disabled={capability === "unsupported"}
                        onClick={() => void handleOpen(item.item_db_id, mode)}
                        className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                          capability === "unsupported"
                            ? "cursor-not-allowed border-border-default text-text-muted"
                            : capability === "derivable"
                              ? "border-semantic-warning text-semantic-warning"
                              : "border-accent-primary text-accent-primary"
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>

                  {entries.some(([, capability]) => capability === "native") ? (
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() =>
                          void handleDownload(item.item_db_id, "podcast_normal")
                        }
                        className="rounded-full border border-accent-primary px-3 py-1 text-xs font-semibold text-accent-primary"
                      >
                        Download Native
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="mt-8 rounded-2xl border border-border-default bg-bg-elevated p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-text-primary">
                Downloads
              </h2>
              <button
                type="button"
                onClick={() => void loadDownloads()}
                className="rounded-full border border-border-default px-3 py-1 text-xs font-semibold text-text-secondary"
              >
                Refresh
              </button>
            </div>
            {downloads.length === 0 ? (
              <p className="text-sm text-text-muted">
                No download records yet.
              </p>
            ) : (
              <div className="space-y-2">
                {downloads.map((download) => (
                  <div
                    key={download.download_id}
                    className="rounded-xl border border-border-default bg-bg-surface px-3 py-2"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-text-primary">
                          {download.title}
                        </p>
                        <p className="text-xs text-text-muted">
                          {download.status} • {download.progress_bytes}
                          {download.total_bytes
                            ? ` / ${download.total_bytes}`
                            : ""}
                        </p>
                        {download.last_error ? (
                          <p className="text-xs text-semantic-warning">
                            {download.last_error}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void handleVerifyDownload(download.download_id)
                          }
                          className="rounded-full border border-border-default px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
                        >
                          Verify
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleDeleteDownload(download.download_id)
                          }
                          className="rounded-full border border-border-default px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="rounded-2xl border border-border-default bg-bg-elevated p-5">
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
                className="rounded-xl border border-border-default bg-bg-surface p-4"
              >
                <p className="font-semibold text-text-primary">{item.title}</p>
                {item.summary ? (
                  <p className="mt-1 text-sm text-text-muted">{item.summary}</p>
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
  );
}
