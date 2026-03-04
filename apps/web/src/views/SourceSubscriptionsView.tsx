import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiGet, apiPost } from "../api/auth";

type ModeCapability = "native" | "derivable" | "unsupported";

interface SubscriptionItem {
  subscription_id: number;
  source_id: string;
  source_type: "reading" | "podcast" | "audiobook";
  title: string;
  cover_url?: string | null;
}

interface ShelfItem {
  item_db_id: number;
  title: string;
  summary?: string | null;
  mode_capabilities: Record<string, ModeCapability>;
}

interface DiscoverItem {
  source_id: string;
  title: string;
  summary?: string | null;
}

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [discoverItems, setDiscoverItems] = useState<DiscoverItem[]>([]);
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [shelfItems, setShelfItems] = useState<ShelfItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const activeSub = useMemo(
    () =>
      subscriptions.find((item) => item.subscription_id === activeSubId) ??
      null,
    [activeSubId, subscriptions],
  );

  const loadSubscriptions = async () => {
    const data = (await apiGet("/api/subscriptions")) as {
      items?: SubscriptionItem[];
    };
    const items = Array.isArray(data.items) ? data.items : [];
    setSubscriptions(items);
    if (items.length > 0) {
      setActiveSubId((prev) => prev ?? items[0].subscription_id);
      setDiscoverItems([]);
      return;
    }

    const discover = (await apiGet("/api/discover/sources")) as {
      items?: DiscoverItem[];
    };
    setDiscoverItems(Array.isArray(discover.items) ? discover.items : []);
    setActiveSubId(null);
    setShelfItems([]);
  };

  const loadShelf = async (subscriptionId: number) => {
    const data = (await apiGet(
      `/api/subscriptions/${subscriptionId}/shelf`,
    )) as { items?: ShelfItem[] };
    setShelfItems(Array.isArray(data.items) ? data.items : []);
  };

  useEffect(() => {
    void (async () => {
      setLoading(true);
      setMessage(null);
      try {
        await loadSubscriptions();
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
      await apiPost("/api/subscriptions", { source_id: sourceId });
      await loadSubscriptions();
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
      await apiPost(`/api/subscriptions/${activeSubId}/refresh`, {});
      await loadShelf(activeSubId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Refresh failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleOpen = async (itemDbId: number, mode: string) => {
    try {
      const data = (await apiPost(`/api/shelf/items/${itemDbId}/open`, {
        mode,
      })) as { path: string; query?: Record<string, string> };
      const query = new URLSearchParams(data.query ?? {}).toString();
      navigate(query ? `${data.path}?${query}` : data.path);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Failed to open mode.",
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
          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse"
            disabled={loading}
          >
            Refresh Shelf
          </button>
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
                </div>
              );
            })}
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
