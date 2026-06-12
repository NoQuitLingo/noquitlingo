import { useEffect, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import {
  authService,
  type SourceDownloadItem,
  sourcesApi,
} from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import PodcastSourceLibraryPanel from "../PodcastSourceLibraryPanel";
import {
  mobileSourcesQueryKeys,
  usePodcastSourceDetailQuery,
  useSourceDownloadsQuery,
  useSourceShelfQuery,
  useSourceSubscriptionsQuery,
} from "../queries";
import { buildSourceLibraryCacheScope } from "../sourceLibraryCacheScope";
import { mergeShelfItemsWithCoverHydration } from "../sourceShelfCovers";
import {
  shouldIncludeSubscriptionInLibrary,
  isBuiltinLocalSource,
} from "../sourceLibraryVisibility";
import { readMobileAccountRegistry } from "../../../lib/platform-init";
import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { surfaceStyles } from "../../../styles/surfaces";
import { SourceSelectorCard } from "./SourceSelectorCard";
import { SourceShelfGrid } from "./SourceShelfGrid";
import { styles } from "./SourcesScreen.styles";
import {
  EMPTY_DOWNLOAD_ITEMS,
  EMPTY_SHELF_ITEMS,
  EMPTY_SUBSCRIPTIONS,
  formatSourceTypeLabel,
  shouldShowInitialSourcesLoading,
  statusRank,
} from "./SourcesScreen.helpers";
import {
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesBackButton,
  SourcesMessageBanner,
  SourcesPageTitle,
} from "./SourcesScreenParts";

export function SourcesScreen({
  hideBack = false,
}: {
  hideBack?: boolean;
} = {}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const backendOverrideEnabled = useSettingsStore(
    (state) => state.backendOverrideEnabled,
  );
  const backendOverrideBaseUrl = useSettingsStore(
    (state) => state.backendBaseUrl,
  );

  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
  const [startingDownloadItemIds, setStartingDownloadItemIds] = useState<
    Set<number>
  >(new Set());
  const [openDownloadMenuItemId, setOpenDownloadMenuItemId] = useState<
    number | null
  >(null);
  const [message, setMessage] = useState<string | null>(null);
  const [
    pendingUnsubscribeSubscriptionId,
    setPendingUnsubscribeSubscriptionId,
  ] = useState<number | null>(null);
  const [localShelfItemCounts, setLocalShelfItemCounts] = useState<
    Record<number, number | null>
  >({});
  const [accountScope, setAccountScope] = useState<{
    activeAccountId: string | null;
    activeBackendBaseUrl: string | null;
  }>({
    activeAccountId: null,
    activeBackendBaseUrl: null,
  });
  const [imageAuthToken, setImageAuthToken] = useState<string | null>(null);

  useEffect(() => {
    trackScreenView("sources");
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const registry = await readMobileAccountRegistry();
        if (cancelled) {
          return;
        }

        const activeAccount =
          registry.accounts.find(
            (account) => account.id === registry.activeAccountId,
          ) ?? null;

        setAccountScope({
          activeAccountId: registry.activeAccountId,
          activeBackendBaseUrl: activeAccount?.backendBaseUrl ?? null,
        });
      } catch {
        if (!cancelled) {
          setAccountScope({
            activeAccountId: null,
            activeBackendBaseUrl: null,
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      let token = await authService.getAccessToken();
      if (token && (await authService.isTokenExpired())) {
        try {
          await authService.refreshAccessToken();
          token = await authService.getAccessToken();
        } catch {
          token = null;
        }
      }

      if (!cancelled) {
        setImageAuthToken(token);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    accountScope.activeAccountId,
    accountScope.activeBackendBaseUrl,
    backendOverrideBaseUrl,
    backendOverrideEnabled,
  ]);

  const cacheScopeKey = useMemo(
    () =>
      buildSourceLibraryCacheScope({
        activeAccountId: accountScope.activeAccountId,
        activeBackendBaseUrl: accountScope.activeBackendBaseUrl,
        backendOverrideEnabled,
        backendOverrideBaseUrl,
      }),
    [
      accountScope.activeAccountId,
      accountScope.activeBackendBaseUrl,
      backendOverrideBaseUrl,
      backendOverrideEnabled,
    ],
  );

  const subscriptionsQuery = useSourceSubscriptionsQuery(cacheScopeKey);
  const downloadsQuery = useSourceDownloadsQuery(cacheScopeKey);
  const shelfQuery = useSourceShelfQuery(cacheScopeKey, activeSubId, {
    includeCover: false,
  });

  const subscriptions = subscriptionsQuery.data?.items ?? EMPTY_SUBSCRIPTIONS;
  const shelfItems = shelfQuery.data?.items ?? EMPTY_SHELF_ITEMS;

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
            return [
              sub.subscription_id,
              Array.isArray(data.items) ? data.items.length : 0,
            ] as const;
          } catch {
            return [sub.subscription_id, null] as const;
          }
        }),
      );

      if (!cancelled) {
        setLocalShelfItemCounts(Object.fromEntries(entries));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [subscriptions]);

  const effectiveSubscriptions = useMemo(
    () =>
      subscriptions.filter((sub) =>
        shouldIncludeSubscriptionInLibrary({
          sourceId: sub.source_id,
          localShelfItemCount: localShelfItemCounts[sub.subscription_id],
          isDesktopRuntime: false,
          backendOverrideEnabled,
        }),
      ),
    [backendOverrideEnabled, localShelfItemCounts, subscriptions],
  );

  useEffect(() => {
    if (effectiveSubscriptions.length === 0) {
      setActiveSubId(null);
      return;
    }
    const currentExists = effectiveSubscriptions.some(
      (item) => item.subscription_id === activeSubId,
    );
    if (!currentExists) {
      setActiveSubId(effectiveSubscriptions[0].subscription_id);
    }
  }, [activeSubId, effectiveSubscriptions]);

  useEffect(() => {
    setIsSourceMenuOpen(false);
    setOpenDownloadMenuItemId(null);
  }, [activeSubId]);

  useEffect(() => {
    setActiveSubId(null);
    setIsSourceMenuOpen(false);
    setOpenDownloadMenuItemId(null);
    setMessage(null);
    setLocalShelfItemCounts({});
  }, [cacheScopeKey]);

  const activeSub = useMemo(
    () =>
      effectiveSubscriptions.find(
        (item) => item.subscription_id === activeSubId,
      ) ?? null,
    [activeSubId, effectiveSubscriptions],
  );
  const isPodcastSourceActive = activeSub?.source_type === "podcast";
  const shelfCoverQuery = useSourceShelfQuery(cacheScopeKey, activeSubId, {
    includeCover: true,
    enabled: !isPodcastSourceActive && shelfItems.length > 0,
  });
  const displayShelfItems = useMemo(
    () =>
      mergeShelfItemsWithCoverHydration(
        shelfItems,
        shelfCoverQuery.data?.items ?? EMPTY_SHELF_ITEMS,
      ),
    [shelfCoverQuery.data?.items, shelfItems],
  );

  const activePodcastDetailQuery = usePodcastSourceDetailQuery(
    cacheScopeKey,
    activeSub?.source_type,
    activeSub?.source_id,
  );

  const downloadByItemId = useMemo(() => {
    const map = new Map<number, SourceDownloadItem>();
    for (const item of downloadsQuery.data?.items ?? EMPTY_DOWNLOAD_ITEMS) {
      const existing = map.get(item.item_db_id);
      if (!existing || statusRank(item.status) > statusRank(existing.status)) {
        map.set(item.item_db_id, item);
      }
    }
    return map;
  }, [downloadsQuery.data?.items]);

  useEffect(() => {
    const hasInFlightDownloads = (
      downloadsQuery.data?.items ?? EMPTY_DOWNLOAD_ITEMS
    ).some((item) => item.status === "downloading" || item.status === "queued");

    if (!hasInFlightDownloads) {
      return;
    }

    const timer = setInterval(() => {
      void downloadsQuery.refetch();
    }, 1500);

    return () => clearInterval(timer);
  }, [downloadsQuery.data?.items, downloadsQuery.refetch]);

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: mobileSourcesQueryKeys.base(cacheScopeKey),
      }),
    ]);
  };

  const unsubscribeMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (subscriptionId: number) => {
      setPendingUnsubscribeSubscriptionId(subscriptionId);
      return sourcesApi.deleteSubscription(subscriptionId);
    },
    onSuccess: async (_data, subscriptionId) => {
      trackEvent({
        event_name: "sources_unsubscribe",
        module: "sources",
        action: "unsubscribe",
        source_type: "source_library",
        content_id: String(subscriptionId),
      });
      await refreshAll();
      setMessage("Source unsubscribed.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to unsubscribe.",
      );
    },
    onSettled: () => {
      setPendingUnsubscribeSubscriptionId(null);
    },
  });

  const refreshShelfMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (subscriptionId: number) =>
      sourcesApi.refreshShelf(subscriptionId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: mobileSourcesQueryKeys.shelf(cacheScopeKey, activeSubId),
      });
      setMessage("Shelf refresh requested.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to refresh shelf.",
      );
    },
  });

  const verifyDownloadMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (downloadId: number) =>
      sourcesApi.verifyDownload(downloadId, true),
    onSuccess: async () => {
      await downloadsQuery.refetch();
      setOpenDownloadMenuItemId(null);
      setMessage("Download verified.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to verify download.",
      );
    },
  });

  const deleteDownloadMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (downloadId: number) => sourcesApi.deleteDownload(downloadId),
    onSuccess: async () => {
      await downloadsQuery.refetch();
      setOpenDownloadMenuItemId(null);
      setMessage("Local download removed.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to remove download.",
      );
    },
  });

  const openItem = async (itemDbId: number, mode: string) => {
    setMessage(null);
    try {
      const data = await sourcesApi.openItem(itemDbId, mode);
      const targetPath = mapBackendRouteToMobile(data.path, data.query ?? {});
      trackEvent({
        event_name: "sources_open_item",
        module: "sources",
        action: "open_item",
        source_type: mode,
        content_id: String(itemDbId),
        attributes: { target_path: targetPath },
      });
      router.push(targetPath as never);
    } catch (error) {
      trackEvent({
        event_name: "sources_open_item_failed",
        module: "sources",
        action: "open_item",
        source_type: mode,
        content_id: String(itemDbId),
        success: false,
      });
      setMessage(
        error instanceof Error ? error.message : "Failed to open content.",
      );
    }
  };

  const startDownload = async (itemDbId: number, mode?: string) => {
    setMessage(null);
    try {
      setStartingDownloadItemIds((prev) => {
        const next = new Set(prev);
        next.add(itemDbId);
        return next;
      });
      setOpenDownloadMenuItemId(null);
      await sourcesApi.startDownload(itemDbId, mode);
      await downloadsQuery.refetch();
      trackEvent({
        event_name: "sources_start_download",
        module: "sources",
        action: "start_download",
        source_type: "source_library",
        content_id: String(itemDbId),
      });
      setMessage("Download started.");
    } catch (error) {
      trackEvent({
        event_name: "sources_start_download_failed",
        module: "sources",
        action: "start_download",
        source_type: "source_library",
        content_id: String(itemDbId),
        success: false,
      });
      setMessage(
        error instanceof Error ? error.message : "Failed to start download.",
      );
    } finally {
      setStartingDownloadItemIds((prev) => {
        const next = new Set(prev);
        next.delete(itemDbId);
        return next;
      });
    }
  };

  const loading = shouldShowInitialSourcesLoading({
    subscriptionsLoading: subscriptionsQuery.isLoading,
    downloadsLoading: downloadsQuery.isLoading,
  });
  const shelfLoading = shelfQuery.isLoading || refreshShelfMutation.isPending;
  const queryError = subscriptionsQuery.error || downloadsQuery.error;
  const queryErrorMessage = queryError
    ? queryError instanceof Error
      ? queryError.message
      : "Sources are temporarily unavailable."
    : null;
  const embeddedInTabs = hideBack;
  const headerTitle = "Source Library";
  const headerDescription = "Switch source, refresh shelf, and open learning modes.";
  const activeSourceSummary =
    activeSub?.summary ||
    (activeSub?.source_type
      ? formatSourceTypeLabel(activeSub.source_type)
      : undefined) ||
    "No source selected";
  const pageContentContainerStyle = {
    paddingHorizontal: 16,
    paddingTop: embeddedInTabs ? 16 : 12,
    paddingBottom: 140,
  };
  const renderPageHeader = () => (
    <>
      {hideBack ? null : <SourcesBackButton onPress={() => router.back()} />}

      <SourcesPageTitle title={headerTitle} description={headerDescription} />

      <SourcesMessageBanner message={message ?? queryErrorMessage} />
    </>
  );
  const renderSourceSelector = () => (
    <SourceSelectorCard
      activeSub={activeSub}
      activeSubId={activeSubId}
      activeSourceSummary={activeSourceSummary}
      isMenuOpen={isSourceMenuOpen}
      isPodcastSourceActive={isPodcastSourceActive}
      isRefreshPending={refreshShelfMutation.isPending}
      subscriptions={effectiveSubscriptions}
      onRefresh={(subscriptionId) => refreshShelfMutation.mutate(subscriptionId)}
      onSelectSubscription={(subscriptionId) => {
        setActiveSubId(subscriptionId);
        setIsSourceMenuOpen(false);
      }}
      onToggleMenu={() => setIsSourceMenuOpen((prev) => !prev)}
    />
  );
  const isVirtualizedShelfActive =
    effectiveSubscriptions.length > 0 &&
    !isPodcastSourceActive;

  return (
    <SafeAreaView
      edges={hideBack ? ["top", "left", "right"] : undefined}
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <View style={styles.pageShell}>
        <View style={styles.backgroundGradientTop} />
        <View style={styles.backgroundGradientMiddle} />

        {loading ? (
          <LoadingSourcesCard />
        ) : isVirtualizedShelfActive ? (
          <View style={styles.foregroundLayer}>
            <SourceShelfGrid
              activeSourceType={activeSub?.source_type}
              contentContainerStyle={pageContentContainerStyle}
              downloadByItemId={downloadByItemId}
              imageAuthToken={imageAuthToken}
              isLoading={shelfLoading}
              items={displayShelfItems}
              ListHeaderComponent={
                <>
                  {renderPageHeader()}
                  {renderSourceSelector()}
                </>
              }
              openDownloadMenuItemId={openDownloadMenuItemId}
              startingDownloadItemIds={startingDownloadItemIds}
              onDeleteDownload={(downloadId) =>
                deleteDownloadMutation.mutate(downloadId)
              }
              onOpenItem={(itemDbId, mode) => void openItem(itemDbId, mode)}
              onStartDownload={(itemDbId, mode) =>
                void startDownload(itemDbId, mode)
              }
              onToggleDownloadMenu={(itemDbId) => {
                setOpenDownloadMenuItemId((prev) =>
                  prev === itemDbId ? null : itemDbId,
                );
              }}
              onVerifyDownload={(downloadId) =>
                verifyDownloadMutation.mutate(downloadId)
              }
            />
          </View>
        ) : (
          <View style={styles.foregroundLayer}>
            <ScrollView
              className="flex-1"
              contentContainerStyle={pageContentContainerStyle}
              keyboardShouldPersistTaps="handled"
            >
              {renderPageHeader()}

              {effectiveSubscriptions.length > 0 ? (
                <>
                  {renderSourceSelector()}

                  {isPodcastSourceActive ? (
                    <PodcastSourceLibraryPanel
                      sourceTitle={activeSub?.title ?? "Podcast Source"}
                      sourceSummary={activeSub?.summary}
                      activeRssUrl={activePodcastDetailQuery.data?.rss_url}
                      activeAuthor={activePodcastDetailQuery.data?.author}
                      activeCategory={activePodcastDetailQuery.data?.category}
                      unsubscribing={
                        activeSubId !== null &&
                        pendingUnsubscribeSubscriptionId === activeSubId
                      }
                      onNotify={setMessage}
                      onUnsubscribe={() => {
                        if (activeSubId !== null) {
                          unsubscribeMutation.mutate(activeSubId);
                        }
                      }}
                    />
                  ) : (
                    <SourceShelfGrid
                      activeSourceType={activeSub?.source_type}
                      downloadByItemId={downloadByItemId}
                      imageAuthToken={imageAuthToken}
                      isLoading={shelfLoading}
                      items={displayShelfItems}
                      openDownloadMenuItemId={openDownloadMenuItemId}
                      startingDownloadItemIds={startingDownloadItemIds}
                      onDeleteDownload={(downloadId) =>
                        deleteDownloadMutation.mutate(downloadId)
                      }
                      onOpenItem={(itemDbId, mode) =>
                        void openItem(itemDbId, mode)
                      }
                      onStartDownload={(itemDbId, mode) =>
                        void startDownload(itemDbId, mode)
                      }
                      onToggleDownloadMenu={(itemDbId) => {
                        setOpenDownloadMenuItemId((prev) =>
                          prev === itemDbId ? null : itemDbId,
                        );
                      }}
                      onVerifyDownload={(downloadId) =>
                        verifyDownloadMutation.mutate(downloadId)
                      }
                    />
                  )}
                </>
              ) : (
                <EmptySourcesPrompt />
              )}
            </ScrollView>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

export default function SourcesRoute() {
  return <SourcesScreen />;
}
