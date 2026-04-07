import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  BookOpen,
  Check,
  ChevronDown,
  Download,
  Headphones,
  Loader2,
  MoreHorizontal,
  Search,
  X,
} from "lucide-react";
import {
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import AppTopNav from "../components/layout/AppTopNav";
import PodcastChannelDiscovery from "../components/podcast/PodcastChannelDiscovery";
import { resolveApiUrl } from "../utils/backendEndpoint";
import { parseDiscoverSourceType } from "../utils/navNoHistoryRouting";

const isBuiltinLocalSource = (sourceId: string) =>
  sourceId.startsWith("builtin:") && sourceId.endsWith(":local");

const DISCOVER_FILTER_OPTIONS = [
  ["all", "All"],
  ["reading", "Reading"],
  ["podcast", "Podcast"],
  ["audiobook", "Audiobook"],
] as const;

const ACCESS_TOKEN_STORAGE_KEY = "access_token";

const getStoredAccessToken = (): string => {
  if (typeof window === "undefined") {
    return "";
  }
  try {
    return window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY)?.trim() || "";
  } catch {
    return "";
  }
};

const appendAssetAccessToken = (url: string): string => {
  const token = getStoredAccessToken();
  if (!token) {
    return url;
  }

  try {
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith("/api/content/asset")) {
      return url;
    }
    if (
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("access_token")
    ) {
      return parsed.toString();
    }
    parsed.searchParams.set("token", token);
    return parsed.toString();
  } catch {
    return url;
  }
};

const resolveCoverImageUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^(data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  return appendAssetAccessToken(resolveApiUrl(trimmed));
};

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const discoverQueryParam = searchParams.get("q") ?? "";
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
  const [discoverQuery, setDiscoverQuery] = useState(() =>
    discoverQueryParam.trim(),
  );
  const [discoverInput, setDiscoverInput] = useState(() => discoverQueryParam);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [pendingSubscribeSourceId, setPendingSubscribeSourceId] = useState<
    string | null
  >(null);
  const [
    pendingUnsubscribeSubscriptionId,
    setPendingUnsubscribeSubscriptionId,
  ] = useState<number | null>(null);
  const [openDownloadMenuItemId, setOpenDownloadMenuItemId] = useState<
    number | null
  >(null);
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
      const target = event.target as Node;
      if (!sourceMenuRef.current?.contains(target)) {
        setIsSourceMenuOpen(false);
      }

      const targetElement = event.target as HTMLElement | null;
      if (!targetElement?.closest("[data-download-menu-root='true']")) {
        setOpenDownloadMenuItemId(null);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsSourceMenuOpen(false);
        setOpenDownloadMenuItemId(null);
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

  const discoverCountByType = useMemo(() => {
    return effectiveDiscoverItems.reduce<
      Record<"all" | "reading" | "podcast" | "audiobook", number>
    >(
      (acc, item) => {
        acc.all += 1;
        acc[item.source_type] += 1;
        return acc;
      },
      {
        all: 0,
        reading: 0,
        podcast: 0,
        audiobook: 0,
      },
    );
  }, [effectiveDiscoverItems]);

  const subscribedVisibleDiscoverCount = useMemo(() => {
    return filteredDiscoverItems.filter((item) =>
      subscribedSourceIds.has(item.source_id),
    ).length;
  }, [filteredDiscoverItems, subscribedSourceIds]);

  useEffect(() => {
    if (!isDiscoverMode) return;
    setDiscoverSourceTypeFilter(
      parseDiscoverSourceType(discoverSourceTypeParam),
    );
  }, [discoverSourceTypeParam, isDiscoverMode]);

  useEffect(() => {
    if (!isDiscoverMode) return;
    setDiscoverInput(discoverQueryParam);
    setDiscoverQuery(discoverQueryParam.trim());
  }, [discoverQueryParam, isDiscoverMode]);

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

  const formatSourceTypeLabel = (
    sourceType: SourceDiscoverItem["source_type"],
  ) => {
    if (sourceType === "reading") return "Reading";
    if (sourceType === "podcast") return "Podcast";
    return "Audiobook";
  };

  const formatModeLabel = (mode: string) => {
    if (mode === "sentence_study") return "Sentence Study";
    return mode.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
  };

  const getModeCapabilityRank = (capability: string) => {
    if (capability === "native") return 3;
    if (capability === "derivable") return 2;
    if (capability === "unsupported") return 1;
    return 0;
  };

  const getModeCapabilityTone = (capability: string) => {
    if (capability === "native") {
      return "border-accent-primary/45 bg-accent-primary/10 text-accent-primary";
    }
    return "border-border-default bg-bg-surface text-text-secondary";
  };

  const formatItemTime = (
    item: SourceShelfItem,
    download: SourceDownloadItem | null,
  ) => {
    const value =
      download?.updated_at ||
      download?.created_at ||
      item.published_at ||
      item.updated_at;
    if (!value) {
      return "No local timestamp";
    }
    const ts = new Date(value);
    if (Number.isNaN(ts.getTime())) {
      return "No local timestamp";
    }
    return ts.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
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
    const normalizedQuery = query?.trim();
    const discover = await sourcesApi.discoverSources(
      normalizedQuery ? normalizedQuery : undefined,
    );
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
        await Promise.all([loadSubscriptions(), loadDownloads()]);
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
    if (!isDiscoverMode) return;
    let cancelled = false;
    void (async () => {
      setDiscoverLoading(true);
      try {
        await loadDiscover(discoverQuery);
      } catch (error) {
        if (!cancelled) {
          setMessage(
            error instanceof Error ? error.message : "Failed to load sources.",
          );
        }
      } finally {
        if (!cancelled) {
          setDiscoverLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [discoverQuery, isDiscoverMode]);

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

  useEffect(() => {
    if (isDiscoverMode) {
      setOpenDownloadMenuItemId(null);
      return;
    }

    if (openDownloadMenuItemId !== null) {
      const downloadHintStillVisible = shelfItems.some(
        (item) => item.item_db_id === openDownloadMenuItemId,
      );
      if (!downloadHintStillVisible) {
        setOpenDownloadMenuItemId(null);
      }
    }
  }, [isDiscoverMode, openDownloadMenuItemId, shelfItems]);

  const subscribeSource = async (sourceId: string) => {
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
    }
  };

  const syncDiscoverParams = ({
    sourceType = discoverSourceTypeFilter,
    query = discoverQuery,
  }: {
    sourceType?: "all" | "reading" | "podcast" | "audiobook";
    query?: string;
  }) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", "discover");
    if (sourceType === "all") {
      nextParams.delete("source_type");
    } else {
      nextParams.set("source_type", sourceType);
    }

    const normalizedQuery = query.trim();
    if (normalizedQuery) {
      nextParams.set("q", normalizedQuery);
    } else {
      nextParams.delete("q");
    }

    setSearchParams(nextParams, { replace: true });
  };

  const handleSubscribe = async (sourceId: string) => {
    setPendingSubscribeSourceId(sourceId);
    try {
      await subscribeSource(sourceId);
    } finally {
      setPendingSubscribeSourceId(null);
    }
  };

  const handleDiscoverSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextQuery = discoverInput.trim();
    setDiscoverQuery(nextQuery);
    syncDiscoverParams({ query: nextQuery });
  };

  const handleClearDiscoverSearch = () => {
    if (!discoverInput && !discoverQuery) return;
    setDiscoverInput("");
    setDiscoverQuery("");
    syncDiscoverParams({ query: "" });
  };

  const handleDiscoverSourceTypeFilterChange = (
    nextFilter: "all" | "reading" | "podcast" | "audiobook",
  ) => {
    setDiscoverSourceTypeFilter(nextFilter);
    syncDiscoverParams({ sourceType: nextFilter });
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
    setPendingUnsubscribeSubscriptionId(subscriptionId);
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
      setPendingUnsubscribeSubscriptionId(null);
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
          <div className="mb-6">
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
                className="mb-4 flex flex-col gap-2 sm:flex-row"
              >
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
                  <input
                    type="text"
                    value={discoverInput}
                    onChange={(event) => setDiscoverInput(event.target.value)}
                    placeholder="Search source providers..."
                    className="w-full rounded-xl border border-border bg-bg-elevated py-2 pl-9 pr-10 text-sm text-text-primary"
                  />
                  {discoverInput || discoverQuery ? (
                    <button
                      type="button"
                      onClick={handleClearDiscoverSearch}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-text-muted transition-colors hover:bg-bg-surface hover:text-text-primary"
                      aria-label="Clear search"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
                <button
                  type="submit"
                  className="inline-flex w-full items-center justify-center gap-1 rounded-xl bg-accent-primary px-3 py-2 text-xs font-semibold text-text-inverse disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                  disabled={discoverLoading}
                >
                  {discoverLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : null}
                  Search
                </button>
              </form>

              <p className="mt-1 text-sm text-text-muted">
                Discover handles subscribe/unsubscribe for each source.
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 font-semibold text-text-secondary">
                  {filteredDiscoverItems.length} visible
                </span>
                <span className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 font-semibold text-text-secondary">
                  {subscribedVisibleDiscoverCount} subscribed
                </span>
                {discoverQuery ? (
                  <span className="rounded-full border border-accent-primary/25 bg-accent-primary/10 px-2.5 py-1 font-semibold text-accent-primary">
                    Query: {discoverQuery}
                  </span>
                ) : null}
              </div>

              <div className="mt-3 -mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
                {DISCOVER_FILTER_OPTIONS.map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => handleDiscoverSourceTypeFilterChange(value)}
                    className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold sm:px-3 sm:text-xs ${
                      discoverSourceTypeFilter === value
                        ? "border-accent-primary bg-accent-primary text-text-inverse"
                        : "border-border-default bg-bg-surface text-text-secondary"
                    }`}
                  >
                    {label} ({discoverCountByType[value]})
                  </button>
                ))}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {filteredDiscoverItems.map((item) => {
                  const linkedSubscription = subscriptionBySourceId.get(
                    item.source_id,
                  );
                  const subscribed = subscribedSourceIds.has(item.source_id);
                  const canUnsubscribe = Boolean(linkedSubscription);
                  const isSubscribePending =
                    pendingSubscribeSourceId === item.source_id;
                  const isUnsubscribePending =
                    pendingUnsubscribeSubscriptionId ===
                    (linkedSubscription?.subscription_id ?? null);
                  const isActionBusy =
                    isSubscribePending || isUnsubscribePending;
                  const modeOptions = (item.supports || []).filter(
                    (mode) => mode !== item.source_type,
                  );
                  const visibleModeOptions = modeOptions.slice(0, 3);
                  const hiddenModeCount = Math.max(
                    0,
                    modeOptions.length - visibleModeOptions.length,
                  );
                  const hasSingleVisibleMode =
                    visibleModeOptions.length === 1 && hiddenModeCount === 0;
                  return (
                    <div
                      key={item.source_id}
                      className="group rounded-xl border border-border bg-bg-elevated p-4 transition-colors hover:border-accent-primary/30"
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className={`relative h-16 w-12 shrink-0 overflow-hidden rounded-md border border-border bg-gradient-to-br ${getBookAccent(
                            item.source_id,
                          )} p-1 text-text-inverse shadow-sm`}
                        >
                          <div className="absolute inset-y-0 left-0 w-1.5 bg-black/25" />
                          <div className="flex h-full items-end justify-end pr-1">
                            <span className="text-xs font-bold leading-none text-white">
                              {getBookMonogram(item.title)}
                            </span>
                          </div>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <p className="line-clamp-2 text-sm font-semibold leading-5 text-text-primary sm:text-base">
                              {item.title}
                            </p>
                            <span className="self-start rounded-full border border-border-default bg-bg-surface px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                              {formatSourceTypeLabel(item.source_type)}
                            </span>
                          </div>
                          {item.summary ? (
                            <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-text-muted sm:text-sm">
                              {item.summary}
                            </p>
                          ) : (
                            <p className="mt-1 text-[13px] leading-5 text-text-muted sm:text-sm">
                              No summary available.
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                          Modes:
                        </span>
                        {visibleModeOptions.length > 0 ? (
                          hasSingleVisibleMode ? (
                            <span className="text-xs font-medium text-text-secondary">
                              {formatModeLabel(visibleModeOptions[0])}
                            </span>
                          ) : (
                            <>
                              {visibleModeOptions.map((mode) => (
                                <span
                                  key={`${item.source_id}-${mode}`}
                                  className="rounded-full border border-accent-primary/20 bg-accent-primary/10 px-2 py-0.5 text-[10px] font-semibold text-accent-primary"
                                >
                                  {formatModeLabel(mode)}
                                </span>
                              ))}
                              {hiddenModeCount > 0 ? (
                                <span className="rounded-full border border-border-default bg-bg-base px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                                  +{hiddenModeCount}
                                </span>
                              ) : null}
                            </>
                          )
                        ) : (
                          <span className="text-xs text-text-muted">
                            Default {formatSourceTypeLabel(item.source_type)}
                          </span>
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {subscribed ? (
                          <span className="inline-flex min-h-8 items-center gap-1 rounded-full border border-accent-primary/35 bg-accent-primary/10 px-3 py-1.5 text-xs font-semibold text-accent-primary">
                            <Check className="h-3 w-3" />
                            Subscribed
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isActionBusy}
                            onClick={() => void handleSubscribe(item.source_id)}
                            className="inline-flex min-h-8 items-center justify-center gap-1 rounded-full bg-accent-primary px-3 py-1.5 text-xs font-semibold text-text-inverse disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isSubscribePending ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : null}
                            Subscribe
                          </button>
                        )}
                        {canUnsubscribe ? (
                          <button
                            type="button"
                            disabled={isActionBusy}
                            onClick={() =>
                              void handleUnsubscribe(
                                linkedSubscription?.subscription_id ?? 0,
                              )
                            }
                            className="inline-flex min-h-8 items-center justify-center gap-1 rounded-full border border-border-default px-2.5 py-1.5 text-[11px] font-semibold text-text-secondary transition-colors hover:border-border-hover hover:bg-bg-surface disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isUnsubscribePending ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : null}
                            Unsubscribe
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {filteredDiscoverItems.length === 0 ? (
                  <div className="md:col-span-2 lg:col-span-3 rounded-xl border border-dashed border-border-default bg-bg-surface p-4 text-sm text-text-muted">
                    {discoverQuery
                      ? "No sources matched this query. Try clearing search or switching source type."
                      : "No sources in this category."}
                  </div>
                ) : null}
              </div>
            </div>
          ) : effectiveSubscriptions.length > 0 ? (
            <>
              <div className="relative z-40 mb-5 rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div className="w-full md:max-w-xl">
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
                            (activeSub?.source_type
                              ? formatSourceTypeLabel(activeSub.source_type)
                              : null) ||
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
                              const active =
                                sub.subscription_id === activeSubId;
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
                                      {formatSourceTypeLabel(sub.source_type)}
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
                  {!isPodcastSourceActive ? (
                    <button
                      type="button"
                      onClick={() => void handleRefresh()}
                      className="inline-flex h-10 items-center justify-center rounded-full border border-accent-primary/40 bg-accent-primary px-5 text-sm font-semibold text-text-inverse shadow-lg shadow-accent-primary/20"
                      disabled={loading}
                    >
                      Refresh Shelf
                    </button>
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
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {shelfItems.map((item) => {
                    const entries = Object.entries(
                      item.mode_capabilities ?? {},
                    );
                    const sortedEntries = [...entries].sort((a, b) => {
                      const rankDiff =
                        getModeCapabilityRank(b[1]) -
                        getModeCapabilityRank(a[1]);
                      if (rankDiff !== 0) return rankDiff;
                      return a[0].localeCompare(b[0]);
                    });
                    const actionableEntries = sortedEntries.filter(
                      ([, capability]) => capability !== "unsupported",
                    );
                    const nativeModes = sortedEntries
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
                    const needsRetry =
                      download?.status === "failed" ||
                      download?.status === "missing" ||
                      download?.status === "deleted";
                    const isDownloadMenuOpen =
                      openDownloadMenuItemId === item.item_db_id;
                    const canTriggerDownload =
                      Boolean(primaryNativeMode) && hasDownloadableNative;
                    const canDownloadNow =
                      canTriggerDownload &&
                      !isDownloading &&
                      download?.status !== "completed";
                    const CoverFallbackIcon =
                      activeSub?.source_type === "audiobook"
                        ? Headphones
                        : BookOpen;
                    const coverImageUrl = resolveCoverImageUrl(item.cover_url);
                    const progressPercent =
                      isDownloading &&
                      download?.total_bytes &&
                      download.total_bytes > 0
                        ? Math.min(
                            100,
                            Math.max(
                              0,
                              (download.progress_bytes / download.total_bytes) *
                                100,
                            ),
                          )
                        : 0;
                    return (
                      <div
                        key={item.item_db_id}
                        className={`group relative flex h-full flex-col rounded-2xl border border-border bg-bg-surface/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:-translate-y-0.5 hover:border-accent-primary/35 ${
                          isDownloadMenuOpen ? "z-30" : ""
                        }`}
                      >
                        <div
                          data-download-menu-root="true"
                          className="relative"
                        >
                          <div
                            className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${getBookAccent(
                              item.title,
                            )}`}
                          >
                            {coverImageUrl ? (
                              <img
                                src={coverImageUrl}
                                alt={item.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.3),transparent_42%)]">
                                <div className="absolute inset-x-3 top-6 rounded-lg border border-border-default/60 bg-bg-surface/80 px-2.5 py-2 text-center backdrop-blur-sm">
                                  <CoverFallbackIcon className="mx-auto h-5 w-5 text-text-primary" />
                                  <p className="mt-2 line-clamp-2 text-[11px] font-semibold leading-tight text-text-primary">
                                    {item.title}
                                  </p>
                                </div>
                              </div>
                            )}

                            <div className="absolute inset-0 bg-gradient-to-t from-bg-overlay/35 via-transparent to-bg-elevated/25" />

                            <span className="absolute left-3 bottom-3 text-lg font-bold tracking-tight text-text-inverse/95">
                              {getBookMonogram(item.title)}
                            </span>

                            <div className="absolute right-2 top-2 z-20 flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  if (!canDownloadNow) {
                                    return;
                                  }
                                  setOpenDownloadMenuItemId(null);
                                  void handleDownload(item.item_db_id);
                                }}
                                disabled={!canDownloadNow}
                                className={`inline-flex h-8 w-8 items-center justify-center rounded-full border shadow-sm backdrop-blur-sm transition-colors disabled:cursor-not-allowed disabled:opacity-80 ${
                                  isDownloading
                                    ? "border-accent-primary/55 bg-accent-primary/20 text-accent-primary"
                                    : download?.status === "completed"
                                      ? "border-semantic-success/70 bg-bg-surface/85 text-semantic-success ring-1 ring-semantic-success/35 shadow-md shadow-semantic-success/20"
                                      : needsRetry
                                        ? "border-semantic-warning/55 bg-semantic-warning/15 text-semantic-warning"
                                        : canTriggerDownload
                                          ? "border-accent-primary/55 bg-bg-overlay/65 text-text-inverse hover:bg-accent-primary/20"
                                          : "border-border-default bg-bg-overlay/65 text-text-muted"
                                }`}
                                title={
                                  isDownloading
                                    ? "Downloading"
                                    : download?.status === "completed"
                                      ? "Downloaded"
                                      : canTriggerDownload
                                        ? "Download"
                                        : "Download unavailable"
                                }
                                aria-label={
                                  isDownloading
                                    ? "Downloading"
                                    : download?.status === "completed"
                                      ? "Downloaded"
                                      : canTriggerDownload
                                        ? "Download"
                                        : "Download unavailable"
                                }
                              >
                                {isDownloading ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : download?.status === "completed" ? (
                                  <Check
                                    className="h-4 w-4"
                                    strokeWidth={2.75}
                                  />
                                ) : (
                                  <Download className="h-4 w-4" />
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  setOpenDownloadMenuItemId((prev) =>
                                    prev === item.item_db_id
                                      ? null
                                      : item.item_db_id,
                                  )
                                }
                                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border-default bg-bg-overlay/65 text-text-inverse shadow-sm backdrop-blur-sm transition-colors hover:border-border-hover"
                                aria-expanded={isDownloadMenuOpen}
                                aria-label="More download actions"
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </button>
                            </div>

                            {isDownloading && progressPercent > 0 ? (
                              <div className="absolute inset-x-0 bottom-0 h-1.5 bg-bg-overlay/55">
                                <div
                                  className="h-full bg-accent-primary transition-all"
                                  style={{ width: `${progressPercent}%` }}
                                />
                              </div>
                            ) : null}
                          </div>

                          {isDownloadMenuOpen ? (
                            <div className="absolute right-0 top-10 z-30 w-44 rounded-xl border border-border bg-bg-surface/95 p-1.5 shadow-xl backdrop-blur-xl">
                              {download?.last_error ? (
                                <p className="px-2 pb-1 text-xs text-semantic-warning">
                                  {download.last_error}
                                </p>
                              ) : null}

                              {canTriggerDownload ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenDownloadMenuItemId(null);
                                    void handleDownload(item.item_db_id);
                                  }}
                                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-accent-primary transition-colors hover:bg-bg-elevated"
                                  disabled={isDownloading}
                                >
                                  <span>
                                    {download?.status === "completed"
                                      ? "Re-download"
                                      : needsRetry
                                        ? "Retry download"
                                        : "Download"}
                                  </span>
                                  <Download className="h-3.5 w-3.5" />
                                </button>
                              ) : null}

                              {download ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenDownloadMenuItemId(null);
                                      void handleVerifyDownload(
                                        download.download_id,
                                      );
                                    }}
                                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-bg-elevated"
                                  >
                                    <span>Check file</span>
                                    <Check className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenDownloadMenuItemId(null);
                                      void handleDeleteDownload(
                                        download.download_id,
                                      );
                                    }}
                                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-bg-elevated"
                                  >
                                    <span>Delete local file</span>
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              ) : null}

                              {!download && !canTriggerDownload ? (
                                <p className="px-2 py-1 text-xs text-text-muted">
                                  No download actions available.
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </div>

                        <div className="mt-3 space-y-2">
                          <h3 className="line-clamp-2 text-sm font-semibold leading-5 text-text-primary">
                            {item.title}
                          </h3>
                          <p className="text-xs text-text-muted">
                            {formatItemTime(item, download)}
                          </p>
                          <div>
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                              Open In
                            </span>
                            {actionableEntries.length > 0 ? (
                              <div className="mt-1 flex flex-wrap gap-1.5">
                                {actionableEntries.map(([mode, capability]) => (
                                  <button
                                    key={`${item.item_db_id}-${mode}`}
                                    type="button"
                                    onClick={() =>
                                      void handleOpen(item.item_db_id, mode)
                                    }
                                    className={`inline-flex min-h-7 min-w-0 max-w-full items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors hover:border-accent-primary/55 ${getModeCapabilityTone(
                                      capability,
                                    )}`}
                                  >
                                    <span className="block truncate">
                                      {formatModeLabel(mode)}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <p className="mt-1 text-xs text-text-muted">
                                No available mode.
                              </p>
                            )}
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
