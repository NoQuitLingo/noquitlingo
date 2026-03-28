import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ChevronDown, Loader2, Search } from "lucide-react";
import {
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import AppTopNav from "../components/layout/AppTopNav";
import PodcastChannelDiscovery from "../components/podcast/PodcastChannelDiscovery";
import { parseDiscoverSourceType } from "../utils/navNoHistoryRouting";

const isBuiltinLocalSource = (sourceId: string) =>
  sourceId.startsWith("builtin:") && sourceId.endsWith(":local");

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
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
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverSourceTypeFilter, setDiscoverSourceTypeFilter] = useState<
    "all" | "reading" | "podcast" | "audiobook"
  >(() => parseDiscoverSourceType(searchParams.get("source_type")));
  const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [localShelfItemCounts, setLocalShelfItemCounts] = useState<
    Record<number, number | null>
  >({});
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);

  const effectiveSubscriptions = useMemo(
    () =>
      subscriptions.filter((sub) => {
        if (!isBuiltinLocalSource(sub.source_id)) {
          return true;
        }
        const itemCount = localShelfItemCounts[sub.subscription_id];
        return itemCount === undefined || itemCount === null || itemCount > 0;
      }),
    [localShelfItemCounts, subscriptions],
  );

  const activeSub = useMemo(
    () =>
      effectiveSubscriptions.find(
        (item) => item.subscription_id === activeSubId,
      ) ?? null,
    [activeSubId, effectiveSubscriptions],
  );

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!sourceMenuRef.current) return;
      if (!sourceMenuRef.current.contains(event.target as Node)) {
        setIsSourceMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsSourceMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const isDiscoverMode = searchParams.get("tab") === "discover";
  const discoverSourceTypeParam = searchParams.get("source_type");
  const activeTab = isDiscoverMode ? "discover" : "library";
  const isPodcastSourceActive =
    !isDiscoverMode && activeSub?.source_type === "podcast";
  const subscribedSourceIds = useMemo(() => {
    return new Set(subscriptions.map((sub) => sub.source_id));
  }, [subscriptions]);
  const subscriptionBySourceId = useMemo(() => {
    const map = new Map<string, SourceSubscriptionItem>();
    for (const sub of subscriptions) {
      map.set(sub.source_id, sub);
    }
    return map;
  }, [subscriptions]);
  const effectiveDiscoverItems = discoverItems;
  const filteredDiscoverItems = useMemo(() => {
    if (discoverSourceTypeFilter === "all") {
      return effectiveDiscoverItems;
    }
    return effectiveDiscoverItems.filter(
      (item) => item.source_type === discoverSourceTypeFilter,
    );
  }, [discoverSourceTypeFilter, effectiveDiscoverItems]);

  useEffect(() => {
    if (!isDiscoverMode) return;
    setDiscoverSourceTypeFilter(
      parseDiscoverSourceType(discoverSourceTypeParam),
    );
  }, [discoverSourceTypeParam, isDiscoverMode]);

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
      return;
    }
    setActiveSubId(null);
    setShelfItems([]);
  };

  useEffect(() => {
    const localSubs = subscriptions.filter((sub) =>
      isBuiltinLocalSource(sub.source_id),
    );
    if (localSubs.length === 0) {
      setLocalShelfItemCounts({});
      return;
    }

    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        localSubs.map(async (sub) => {
          try {
            const data = await sourcesApi.getShelf(sub.subscription_id);
            const count = Array.isArray(data.items) ? data.items.length : 0;
            return [sub.subscription_id, count] as const;
          } catch {
            return [sub.subscription_id, null] as const;
          }
        }),
      );

      if (cancelled) return;
      setLocalShelfItemCounts(Object.fromEntries(entries));
    })();

    return () => {
      cancelled = true;
    };
  }, [subscriptions]);

  useEffect(() => {
    if (effectiveSubscriptions.length === 0) {
      setActiveSubId(null);
      setShelfItems([]);
      return;
    }

    const currentIsVisible = effectiveSubscriptions.some(
      (sub) => sub.subscription_id === activeSubId,
    );
    if (!currentIsVisible) {
      setActiveSubId(effectiveSubscriptions[0].subscription_id);
    }
  }, [activeSubId, effectiveSubscriptions]);

  const loadDiscover = async (query?: string) => {
    const discover = await sourcesApi.discoverSources(query);
    setDiscoverItems(Array.isArray(discover.items) ? discover.items : []);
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
        if (isDiscoverMode) {
          await Promise.all([
            loadSubscriptions(),
            loadDownloads(),
            loadDiscover(discoverQuery),
          ]);
        } else {
          await Promise.all([loadSubscriptions(), loadDownloads()]);
        }
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Failed to load sources.",
        );
      } finally {
        setLoading(false);
      }
    })();
  }, [isDiscoverMode]);

  useEffect(() => {
    if (activeSubId === null || isDiscoverMode || isPodcastSourceActive) return;
    void (async () => {
      try {
        await loadShelf(activeSubId);
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Failed to load shelf.",
        );
      }
    })();
  }, [activeSubId, isDiscoverMode, isPodcastSourceActive]);

  const subscribeSource = async (sourceId: string) => {
    setLoading(true);
    setMessage(null);
    try {
      const response = await sourcesApi.createSubscription(sourceId);
      const createdSubscriptionId =
        response.subscription?.subscription_id ?? null;
      await loadSubscriptions();
      await loadDownloads();
      await loadDiscover(discoverQuery);
      return createdSubscriptionId;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Subscribe failed.");
      return null;
    } finally {
      setLoading(false);
    }
  };

  const handleSubscribe = async (sourceId: string) => {
    await subscribeSource(sourceId);
  };

  const handleDiscoverSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextQuery = discoverQuery.trim();
    setDiscoverQuery(nextQuery);
    await loadDiscover(nextQuery);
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

  const handleUnsubscribe = async (subscriptionId: number) => {
    if (!subscriptionId) {
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      await sourcesApi.deleteSubscription(subscriptionId);
      await loadSubscriptions();
      await loadDownloads();
      if (isDiscoverMode) {
        await loadDiscover(discoverQuery);
      }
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

  if (loading && (!isDiscoverMode || discoverItems.length === 0)) {
    return (
      <div className="relative h-safe-viewport overflow-hidden bg-bg-base font-sans text-text-primary flex flex-col">
        <AppTopNav activeTab={activeTab} />
        <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
          <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
          <div className="fixed inset-0 opacity-30 pointer-events-none">
            <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
            <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
          </div>
          <div className="relative z-10 flex h-full items-center justify-center px-4 text-text-muted">
            Loading sources...
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-bg-base font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab={activeTab} />
      <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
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

        <div className="relative z-10 mx-auto w-full max-w-6xl p-6 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12 md:pb-12">
          <div className="mb-6 flex items-center justify-between gap-4">
            <div>
              <h1 className="text-4xl font-serif font-bold tracking-tight text-text-primary md:text-5xl">
                {isDiscoverMode ? "Discover Sources" : "Source Library"}
              </h1>
              <p className="mt-2 text-sm text-text-muted">
                {isDiscoverMode
                  ? "Search source providers and manage subscriptions."
                  : "Switch source, refresh shelf, and open learning modes."}
              </p>
              {!isDiscoverMode && activeSub ? (
                <p className="mt-1 text-xs text-text-muted">
                  {shelfItems.length} items in current source
                </p>
              ) : null}
            </div>
            {!isDiscoverMode && activeSub ? (
              <div className="flex items-center gap-2">
                {!isPodcastSourceActive ? (
                  <button
                    type="button"
                    onClick={() => void handleRefresh()}
                    className="rounded-full border border-accent-primary/40 bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-lg shadow-accent-primary/20"
                    disabled={loading}
                  >
                    Refresh Shelf
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {message ? (
            <div className="mb-4 rounded-xl border border-border bg-bg-surface/95 px-4 py-3 text-sm text-text-muted shadow-lg backdrop-blur-xl">
              {message}
            </div>
          ) : null}

          {isDiscoverMode ? (
            <div className="rounded-2xl border border-border bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl">
              <form
                onSubmit={(event) => void handleDiscoverSearch(event)}
                className="mb-4 flex gap-2"
              >
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
                  <input
                    type="text"
                    value={discoverQuery}
                    onChange={(event) => setDiscoverQuery(event.target.value)}
                    placeholder="Search source providers..."
                    className="w-full rounded-xl border border-border bg-bg-elevated py-2 pl-9 pr-3 text-sm text-text-primary"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-xl bg-accent-primary px-3 py-2 text-xs font-semibold text-text-inverse"
                >
                  Search
                </button>
              </form>

              <p className="mt-1 text-sm text-text-muted">
                Discover handles subscribe/unsubscribe for each source.
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {(
                  [
                    ["all", "All"],
                    ["reading", "Reading"],
                    ["podcast", "Podcast"],
                    ["audiobook", "Audiobook"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setDiscoverSourceTypeFilter(value)}
                    className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                      discoverSourceTypeFilter === value
                        ? "border-accent-primary bg-accent-primary text-text-inverse"
                        : "border-border-default bg-bg-surface text-text-secondary"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredDiscoverItems.map((item) => {
                  const linkedSubscription = subscriptionBySourceId.get(
                    item.source_id,
                  );
                  const subscribed = subscribedSourceIds.has(item.source_id);
                  const canUnsubscribe = Boolean(linkedSubscription);
                  return (
                    <div
                      key={item.source_id}
                      className="rounded-xl border border-border bg-bg-elevated p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold text-text-primary">
                          {item.title}
                        </p>
                        <span className="rounded-full border border-border-default bg-bg-surface px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                          {item.source_type}
                        </span>
                      </div>
                      {item.summary ? (
                        <p className="mt-1 text-sm text-text-muted">
                          {item.summary}
                        </p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {(item.supports || []).slice(0, 4).map((mode) => (
                          <span
                            key={`${item.source_id}-${mode}`}
                            className="rounded-full border border-accent-primary/20 bg-accent-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent-primary"
                          >
                            {mode}
                          </span>
                        ))}
                      </div>
                      <p
                        className="mt-2 truncate text-[11px] text-text-muted"
                        title={item.source_id}
                      >
                        source_id: {item.source_id}
                      </p>
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={subscribed || loading}
                          onClick={() => void handleSubscribe(item.source_id)}
                          className="rounded-full bg-accent-primary px-3 py-1.5 text-xs font-semibold text-text-inverse disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {subscribed ? "Subscribed" : "Subscribe"}
                        </button>
                        {canUnsubscribe ? (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() =>
                              void handleUnsubscribe(
                                linkedSubscription?.subscription_id ?? 0,
                              )
                            }
                            className="rounded-full border border-border-default px-3 py-1.5 text-xs font-semibold text-text-secondary"
                          >
                            Unsubscribe
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {filteredDiscoverItems.length === 0 ? (
                  <div className="md:col-span-2 rounded-xl border border-dashed border-border-default bg-bg-surface p-4 text-sm text-text-muted">
                    No sources in this category.
                  </div>
                ) : null}
              </div>
            </div>
          ) : effectiveSubscriptions.length > 0 ? (
            <>
              <div className="relative z-40 mb-5 rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Active Source
                </label>
                <div ref={sourceMenuRef} className="relative z-40">
                  <button
                    type="button"
                    onClick={() => setIsSourceMenuOpen((prev) => !prev)}
                    className="w-full rounded-xl border border-border bg-bg-elevated px-3 py-2.5 pr-10 text-left shadow-sm transition-colors hover:border-border-hover focus:border-accent-primary/50 focus:outline-none focus:ring-2 focus:ring-accent-primary/20"
                  >
                    <p className="truncate text-sm font-semibold text-text-primary">
                      {activeSub?.title ?? "Select source"}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-text-muted">
                      {activeSub?.summary ||
                        activeSub?.source_type ||
                        "No source selected"}
                    </p>
                  </button>
                  <ChevronDown
                    className={`pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted transition-transform ${
                      isSourceMenuOpen ? "rotate-180" : ""
                    }`}
                  />

                  {isSourceMenuOpen ? (
                    <div className="absolute z-[120] mt-2 w-full overflow-hidden rounded-xl border border-border bg-bg-surface shadow-2xl">
                      <div className="max-h-72 overflow-y-auto p-1.5">
                        {effectiveSubscriptions.map((sub) => {
                          const active = sub.subscription_id === activeSubId;
                          return (
                            <button
                              key={sub.subscription_id}
                              type="button"
                              onClick={() => {
                                setActiveSubId(sub.subscription_id);
                                setIsSourceMenuOpen(false);
                              }}
                              className={`mb-1 w-full rounded-lg border px-3 py-2 text-left last:mb-0 ${
                                active
                                  ? "border-accent-primary/40 bg-accent-primary/10"
                                  : "border-transparent hover:border-border hover:bg-bg-elevated"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <p className="truncate text-sm font-semibold text-text-primary">
                                  {sub.title}
                                </p>
                                <span className="rounded-full border border-border-default bg-bg-base px-2 py-0.5 text-[10px] uppercase tracking-wide text-text-muted">
                                  {sub.source_type}
                                </span>
                              </div>
                              {sub.summary ? (
                                <p className="mt-0.5 truncate text-xs text-text-muted">
                                  {sub.summary}
                                </p>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>

              {isPodcastSourceActive ? (
                <div className="rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                  <PodcastChannelDiscovery
                    compact
                    onNotify={(msg) => {
                      setMessage(msg);
                    }}
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {shelfItems.map((item) => {
                    const entries = Object.entries(
                      item.mode_capabilities ?? {},
                    );
                    const nativeModes = entries
                      .filter(([, capability]) => capability === "native")
                      .map(([mode]) => mode);
                    const primaryNativeMode = nativeModes[0] ?? null;
                    const hasDownloadableNative = Boolean(
                      (item.resources?.native || []).some((resource) => {
                        const url = resource?.download_url;
                        return typeof url === "string" && url.trim().length > 0;
                      }),
                    );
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

                            {download?.total_bytes &&
                            download.total_bytes > 0 ? (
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
                            {primaryNativeMode && hasDownloadableNative ? (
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
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-border bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl">
              <h2 className="text-lg font-semibold text-text-primary">
                No subscribed sources
              </h2>
              <p className="mt-1 text-sm text-text-muted">
                Library only shows subscribed sources and their item list.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
