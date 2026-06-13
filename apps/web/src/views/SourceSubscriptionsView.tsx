import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import {
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import AppTopNav from "../components/layout/AppTopNav";
import PodcastChannelDiscovery from "../components/podcast/PodcastChannelDiscovery";
import { useGlobalState } from "../context/GlobalContext";
import { readAccountRegistry } from "../auth/accountProfiles";
import { isDesktopRuntime } from "../utils/desktopBridge";
import {
  nextShelfRequestVersion,
  shouldApplyShelfResponse,
} from "./sourceSubscriptions/shelfRequestGuard";
import {
  isBuiltinLocalSource,
  shouldIncludeSubscriptionInLibrary,
} from "./sourceSubscriptions/localSourceVisibility";
import { buildSourceLibraryCacheScope } from "./sourceSubscriptions/cacheScope";
import ActiveSourceSelector from "./sourceSubscriptions/ActiveSourceSelector";
import ShelfItemsGrid from "./sourceSubscriptions/ShelfItemsGrid";
import {
  hasStructuredShelfThumbnail,
  needsShelfCoverHydration,
} from "./sourceSubscriptions/shelfCoverHydration";

const formatSourceTypeLabel = (
  sourceType: SourceSubscriptionItem["source_type"],
) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "podcast") return "Podcast";
  if (sourceType === "visual-reading") return "Visual Reading";
  return "Audiobook";
};

type ShelfCoverCacheEntry = {
  cover_url?: string | null;
  cover?: SourceShelfItem["cover"] | null;
};

export default function SourceSubscriptionsView() {
  const navigate = useNavigate();
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = isDesktopRuntime();
  const accountRegistry = readAccountRegistry();
  const activeAccount =
    accountRegistry.accounts.find(
      (account) => account.id === accountRegistry.activeAccountId,
    ) || null;
  const cacheScopeKey = buildSourceLibraryCacheScope({
    activeAccountId: accountRegistry.activeAccountId,
    activeBackendBaseUrl: activeAccount?.backendBaseUrl,
    backendOverrideEnabled: settings.backendOverrideEnabled,
    backendOverrideBaseUrl: settings.backendBaseUrl,
  });
  const [subscriptions, setSubscriptions] = useState<SourceSubscriptionItem[]>(
    [],
  );
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [shelfItems, setShelfItems] = useState<SourceShelfItem[]>([]);
  const [downloads, setDownloads] = useState<SourceDownloadItem[]>([]);
  const [startingDownloadItemIds, setStartingDownloadItemIds] = useState<
    Set<number>
  >(new Set());
  const [, setPendingUnsubscribeSubscriptionId] = useState<number | null>(null);
  const [openDownloadMenuItemId, setOpenDownloadMenuItemId] = useState<
    number | null
  >(null);
  const [loading, setLoading] = useState(false);
  const [shelfLoading, setShelfLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [localShelfItemCounts, setLocalShelfItemCounts] = useState<
    Record<number, number | null>
  >({});
  const shelfRequestVersionRef = useRef(0);
  const shelfPrefetchInFlightRef = useRef<Set<number>>(new Set());
  const shelfItemsBySubscriptionRef = useRef<Record<number, SourceShelfItem[]>>(
    {},
  );
  const shelfCoverBySubscriptionRef = useRef<
    Record<number, Record<number, ShelfCoverCacheEntry>>
  >({});
  const previousCacheScopeRef = useRef<string | null>(null);

  const effectiveSubscriptions = useMemo(
    () =>
      subscriptions.filter((sub) =>
        shouldIncludeSubscriptionInLibrary({
          sourceId: sub.source_id,
          localShelfItemCount: localShelfItemCounts[sub.subscription_id],
          isDesktopRuntime: desktopRuntime,
          backendOverrideEnabled: settings.backendOverrideEnabled,
        }),
      ),
    [
      desktopRuntime,
      localShelfItemCounts,
      settings.backendOverrideEnabled,
      subscriptions,
    ],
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
      const targetElement = event.target as HTMLElement | null;
      if (!targetElement?.closest("[data-download-menu-root='true']")) {
        setOpenDownloadMenuItemId(null);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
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

  const topNavActiveTab = "sources" as const;
  const isPodcastSourceActive = activeSub?.source_type === "podcast";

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

  const loadSubscriptions = async () => {
    const data = await sourcesApi.listSubscriptions();
    const items = Array.isArray(data.items) ? data.items : [];
    setSubscriptions(items);
    if (items.length > 0) {
      setActiveSubId((prev) => prev ?? items[0].subscription_id);
      return;
    }
    setActiveSubId(null);
    setShelfLoading(false);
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
            const data = await sourcesApi.getShelf(sub.subscription_id, {
              includeCover: false,
            });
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

  const mergeShelfCoverCache = useCallback(
    (subscriptionId: number, items: SourceShelfItem[]): SourceShelfItem[] => {
      const coverMap =
        shelfCoverBySubscriptionRef.current[subscriptionId] || {};
      if (Object.keys(coverMap).length === 0) {
        return items;
      }
      return items.map((item) => {
        const cached = coverMap[item.item_db_id];
        if (!cached) {
          return item;
        }
        return {
          ...item,
          cover_url: item.cover_url ?? cached.cover_url ?? null,
          cover: hasStructuredShelfThumbnail(item)
            ? item.cover
            : (cached.cover ?? item.cover ?? null),
        };
      });
    },
    [],
  );

  const fetchShelfItems = useCallback(
    async (subscriptionId: number, options?: { includeCover?: boolean }) => {
      const includeCover = options?.includeCover !== false;
      const data = await sourcesApi.getShelf(subscriptionId, { includeCover });
      const items = Array.isArray(data.items) ? data.items : [];

      if (includeCover) {
        const coverMap: Record<number, ShelfCoverCacheEntry> = {};
        for (const item of items) {
          const cover =
            typeof item.cover_url === "string" ? item.cover_url.trim() : "";
          if (!cover && !hasStructuredShelfThumbnail(item)) continue;
          coverMap[item.item_db_id] = {
            cover_url: cover || null,
            cover: item.cover ?? null,
          };
        }
        shelfCoverBySubscriptionRef.current = {
          ...shelfCoverBySubscriptionRef.current,
          [subscriptionId]: coverMap,
        };
        return items;
      }

      return mergeShelfCoverCache(subscriptionId, items);
    },
    [mergeShelfCoverCache],
  );

  const hydrateShelfCovers = useCallback(
    async (subscriptionId: number) => {
      try {
        const itemsWithCover = await fetchShelfItems(subscriptionId, {
          includeCover: true,
        });
        const merged = mergeShelfCoverCache(subscriptionId, itemsWithCover);
        shelfItemsBySubscriptionRef.current = {
          ...shelfItemsBySubscriptionRef.current,
          [subscriptionId]: merged,
        };

        setShelfItems((prev) => {
          if (activeSubId !== subscriptionId) {
            return prev;
          }
          return mergeShelfCoverCache(subscriptionId, prev);
        });
      } catch {
        // ignore cover hydration errors; lightweight shelf is already rendered
      }
    },
    [activeSubId, fetchShelfItems, mergeShelfCoverCache],
  );

  const loadDownloads = useCallback(async () => {
    const data = await sourcesApi.listDownloads();
    setDownloads(Array.isArray(data.items) ? data.items : []);
  }, []);

  useEffect(() => {
    if (effectiveSubscriptions.length === 0) {
      return;
    }

    let cancelled = false;
    void (async () => {
      const targets = effectiveSubscriptions.filter((sub) => {
        if (sub.subscription_id === activeSubId) {
          return false;
        }
        if (sub.source_type === "podcast") {
          return false;
        }
        if (shelfItemsBySubscriptionRef.current[sub.subscription_id]) {
          return false;
        }
        if (shelfPrefetchInFlightRef.current.has(sub.subscription_id)) {
          return false;
        }
        return true;
      });

      for (const sub of targets) {
        if (cancelled) {
          return;
        }
        shelfPrefetchInFlightRef.current.add(sub.subscription_id);
        try {
          const prefetchedItems = await fetchShelfItems(sub.subscription_id, {
            includeCover: false,
          });
          if (cancelled) {
            return;
          }
          shelfItemsBySubscriptionRef.current = {
            ...shelfItemsBySubscriptionRef.current,
            [sub.subscription_id]: prefetchedItems,
          };
        } catch {
          // ignore prefetch failures; active selection still fetches on demand
        } finally {
          shelfPrefetchInFlightRef.current.delete(sub.subscription_id);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSubId, effectiveSubscriptions, fetchShelfItems]);

  useEffect(() => {
    if (previousCacheScopeRef.current === null) {
      previousCacheScopeRef.current = cacheScopeKey;
      return;
    }
    if (previousCacheScopeRef.current === cacheScopeKey) {
      return;
    }

    previousCacheScopeRef.current = cacheScopeKey;
    shelfRequestVersionRef.current = 0;
    shelfPrefetchInFlightRef.current = new Set();
    shelfItemsBySubscriptionRef.current = {};
    shelfCoverBySubscriptionRef.current = {};

    setSubscriptions([]);
    setActiveSubId(null);
    setShelfItems([]);
    setDownloads([]);
    setStartingDownloadItemIds(new Set());
    setOpenDownloadMenuItemId(null);
    setLocalShelfItemCounts({});
    setMessage(null);
  }, [cacheScopeKey]);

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
  }, [cacheScopeKey, loadDownloads]);

  useEffect(() => {
    const requestVersion = nextShelfRequestVersion(shelfRequestVersionRef);
    if (activeSubId === null || isPodcastSourceActive) {
      setShelfLoading(false);
      return;
    }
    const requestSubscriptionId = activeSubId;
    const cachedItems =
      shelfItemsBySubscriptionRef.current[requestSubscriptionId] || null;
    if (cachedItems) {
      setShelfItems(cachedItems);
      setShelfLoading(false);
    } else {
      setShelfItems([]);
      setShelfLoading(true);
    }

    let cancelled = false;
    void (async () => {
      try {
        const nextItems = await fetchShelfItems(requestSubscriptionId, {
          includeCover: false,
        });
        if (
          !shouldApplyShelfResponse({
            requestVersion,
            latestRequestVersion: shelfRequestVersionRef.current,
            requestSubscriptionId,
            activeSubscriptionId: activeSubId,
          })
        ) {
          return;
        }
        shelfItemsBySubscriptionRef.current = {
          ...shelfItemsBySubscriptionRef.current,
          [requestSubscriptionId]: nextItems,
        };
        setShelfItems(nextItems);
        setShelfLoading(false);

        if (needsShelfCoverHydration(nextItems)) {
          void hydrateShelfCovers(requestSubscriptionId);
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        setMessage(
          error instanceof Error ? error.message : "Failed to load shelf.",
        );
      } finally {
        if (
          shouldApplyShelfResponse({
            requestVersion,
            latestRequestVersion: shelfRequestVersionRef.current,
            requestSubscriptionId,
            activeSubscriptionId: activeSubId,
          })
        ) {
          setShelfLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSubId, hydrateShelfCovers, isPodcastSourceActive]);

  useEffect(() => {
    if (openDownloadMenuItemId !== null) {
      const downloadHintStillVisible = shelfItems.some(
        (item) => item.item_db_id === openDownloadMenuItemId,
      );
      if (!downloadHintStillVisible) {
        setOpenDownloadMenuItemId(null);
      }
    }
  }, [openDownloadMenuItemId, shelfItems]);

  const handleRefresh = async () => {
    if (!activeSubId) return;
    setLoading(true);
    setShelfLoading(true);
    setMessage(null);
    try {
      await sourcesApi.refreshShelf(activeSubId);
      const nextItems = await fetchShelfItems(activeSubId, {
        includeCover: false,
      });
      shelfItemsBySubscriptionRef.current = {
        ...shelfItemsBySubscriptionRef.current,
        [activeSubId]: nextItems,
      };
      setShelfItems(nextItems);
      void hydrateShelfCovers(activeSubId);
      await loadDownloads();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Refresh failed.");
    } finally {
      setShelfLoading(false);
      setLoading(false);
    }
  };

  const handleOpen = useCallback(
    async (itemDbId: number, mode: string) => {
      try {
        const data = await sourcesApi.openItem(itemDbId, mode);
        const query = new URLSearchParams(data.query ?? {}).toString();
        navigate(query ? `${data.path}?${query}` : data.path);
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Failed to open mode.",
        );
      }
    },
    [navigate],
  );

  const handleDownload = useCallback(
    (itemDbId: number) => {
      let shouldStart = false;
      setStartingDownloadItemIds((prev) => {
        if (prev.has(itemDbId)) {
          return prev;
        }
        shouldStart = true;
        return new Set(prev).add(itemDbId);
      });
      if (!shouldStart) {
        return;
      }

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
            error instanceof Error
              ? error.message
              : "Failed to start download.",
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
    },
    [loadDownloads],
  );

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
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Unsubscribe failed.",
      );
    } finally {
      setPendingUnsubscribeSubscriptionId(null);
    }
  };

  const handleVerifyDownload = useCallback(
    async (downloadId: number) => {
      try {
        await sourcesApi.verifyDownload(downloadId, true);
        await loadDownloads();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Verify failed.");
      }
    },
    [loadDownloads],
  );

  const handleDeleteDownload = useCallback(
    async (downloadId: number) => {
      try {
        await sourcesApi.deleteDownload(downloadId);
        await loadDownloads();
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Delete download failed.",
        );
      }
    },
    [loadDownloads],
  );

  const handleToggleDownloadMenu = useCallback((itemDbId: number) => {
    setOpenDownloadMenuItemId((prev) => (prev === itemDbId ? null : itemDbId));
  }, []);

  const handleCloseDownloadMenu = useCallback(() => {
    setOpenDownloadMenuItemId(null);
  }, []);

  const handleActiveSourceSelect = useCallback((subscriptionId: number) => {
    setActiveSubId(subscriptionId);
  }, []);

  if (loading) {
    return (
      <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col">
        <AppTopNav activeTab={topNavActiveTab} />
        <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
          <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
          <div className="fixed inset-0 opacity-30 pointer-events-none">
            <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
            <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
          </div>
          <div className="relative z-10 flex h-full items-center justify-center px-4 text-text-muted">
            Loading sources...
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab={topNavActiveTab} />
      <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <div className="relative z-10 mx-auto w-full max-w-6xl px-4 py-4 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:px-8 md:py-8 md:pb-12">
          <div className="mb-5 md:mb-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <div>
                <h1 className="text-4xl font-serif font-bold tracking-tight text-text-primary md:text-5xl">
                  Local Library
                </h1>
                <p className="mt-2 text-sm text-text-muted">
                  Browse local books, comics, and audiobooks from your content library.
                </p>
              </div>
            </div>
          </div>

          {message ? (
            <div className="mb-4 rounded-xl border border-border bg-surface-card/95 px-4 py-3 text-sm text-text-muted shadow-lg backdrop-blur-xl">
              {message}
            </div>
          ) : null}

          {effectiveSubscriptions.length > 0 ? (
            <>
              <div className="relative z-40 mb-5 rounded-2xl border border-border bg-surface-card/95 p-4 shadow-xl backdrop-blur-xl">
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div className="w-full md:max-w-xl">
                    <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Active Source
                    </label>
                    <ActiveSourceSelector
                      activeSubId={activeSubId}
                      activeTitle={activeSub?.title ?? "Select source"}
                      activeSummary={
                        activeSub?.summary ||
                        (activeSub?.source_type
                          ? formatSourceTypeLabel(activeSub.source_type)
                          : "") ||
                        "No source selected"
                      }
                      subscriptions={effectiveSubscriptions}
                      onSelect={handleActiveSourceSelect}
                    />
                  </div>
                  {!isPodcastSourceActive ? (
                    <button
                      type="button"
                      onClick={() => void handleRefresh()}
                      className="inline-flex h-10 items-center justify-center rounded-full border border-action-primary-bg/40 bg-action-primary-bg px-5 text-sm font-semibold text-text-inverse shadow-lg shadow-action-primary-bg/20"
                      disabled={loading}
                    >
                      Refresh Shelf
                    </button>
                  ) : null}
                </div>
              </div>

              {isPodcastSourceActive ? (
                <div className="rounded-2xl border border-border bg-surface-card/95 p-4 shadow-xl backdrop-blur-xl">
                  <PodcastChannelDiscovery
                    compact
                    onNotify={(msg) => {
                      setMessage(msg);
                    }}
                  />
                </div>
              ) : shelfLoading && shelfItems.length === 0 ? (
                <div className="flex min-h-[16rem] items-center justify-center rounded-2xl border border-border bg-surface-card/95 p-6 text-sm text-text-muted shadow-xl backdrop-blur-xl">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading shelf items...
                  </span>
                </div>
              ) : shelfItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border-default bg-surface-card/85 p-6 text-sm text-text-muted shadow-xl backdrop-blur-xl">
                  No items in this source shelf yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {shelfLoading ? (
                    <div className="inline-flex items-center gap-2 rounded-full border border-border-default bg-surface-card/90 px-3 py-1 text-xs font-medium text-text-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Updating shelf in background...
                    </div>
                  ) : null}
                  <ShelfItemsGrid
                    shelfItems={shelfItems}
                    activeSourceType={activeSub?.source_type}
                    downloadByItemId={downloadByItemId}
                    startingDownloadItemIds={startingDownloadItemIds}
                    openDownloadMenuItemId={openDownloadMenuItemId}
                    onDownload={handleDownload}
                    onToggleDownloadMenu={handleToggleDownloadMenu}
                    onCloseDownloadMenu={handleCloseDownloadMenu}
                    onVerifyDownload={handleVerifyDownload}
                    onDeleteDownload={handleDeleteDownload}
                    onOpen={handleOpen}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-border bg-surface-card/95 p-5 shadow-xl backdrop-blur-xl">
              <h2 className="text-lg font-semibold text-text-primary">
                No local library sources
              </h2>
              <p className="mt-1 text-sm text-text-muted">
                Add content under the configured local library folders, then refresh the shelf.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
