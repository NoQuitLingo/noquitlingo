import { useEffect, useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  authService,
  type SourceDownloadItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import PodcastSourceLibraryPanel from "../PodcastSourceLibraryPanel";
import {
  mobileSourcesQueryKeys,
  usePodcastSourceDetailQuery,
  useSourceDiscoverQuery,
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
import { useDiscoverSourceMetrics } from "../useDiscoverSourceMetrics";
import { readMobileAccountRegistry } from "../../../lib/platform-init";
import { mobileRoutes } from "../../../navigation/routes";
import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { surfaceStyles } from "../../../styles/surfaces";
import { DiscoverSourceCard } from "./DiscoverSourceCard";
import { SourceSelectorCard } from "./SourceSelectorCard";
import { SourceShelfGrid } from "./SourceShelfGrid";
import { styles } from "./SourcesScreen.styles";
import {
  EMPTY_DISCOVER_ITEMS,
  EMPTY_DOWNLOAD_ITEMS,
  EMPTY_SHELF_ITEMS,
  EMPTY_SUBSCRIPTIONS,
  type DiscoverSourceFilter,
  type SourceTab,
  formatSourceTypeLabel,
  parseSourceFilter,
  parseSourceTab,
  shouldShowInitialSourcesLoading,
  statusRank,
} from "./SourcesScreen.helpers";
import {
  DiscoverControls,
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesBackButton,
  SourcesMessageBanner,
  SourcesPageTitle,
  SourcesTabRail,
} from "./SourcesScreenParts";

export function SourcesScreen({
  forcedTab,
  hideBack = false,
}: {
  forcedTab?: SourceTab;
  hideBack?: boolean;
} = {}) {
  const router = useRouter();
  const params = useLocalSearchParams<{
    tab?: string;
    source_type?: string;
    q?: string;
  }>();
  const queryClient = useQueryClient();
  const backendOverrideEnabled = useSettingsStore(
    (state) => state.backendOverrideEnabled,
  );
  const backendOverrideBaseUrl = useSettingsStore(
    (state) => state.backendBaseUrl,
  );

  const [activeTab, setActiveTab] = useState<SourceTab>(
    () => forcedTab ?? parseSourceTab(params.tab),
  );
  const [discoverInput, setDiscoverInput] = useState(() => params.q ?? "");
  const [discoverQuery, setDiscoverQuery] = useState(() =>
    (params.q ?? "").trim(),
  );
  const [discoverSourceTypeFilter, setDiscoverSourceTypeFilter] =
    useState<DiscoverSourceFilter>(() => parseSourceFilter(params.source_type));
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
  const [startingDownloadItemIds, setStartingDownloadItemIds] = useState<
    Set<number>
  >(new Set());
  const [openDownloadMenuItemId, setOpenDownloadMenuItemId] = useState<
    number | null
  >(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pendingSubscribeSourceId, setPendingSubscribeSourceId] = useState<
    string | null
  >(null);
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
    trackScreenView("sources", {
      initial_tab: activeTab,
      source_filter: discoverSourceTypeFilter,
    });
  }, [activeTab, discoverSourceTypeFilter]);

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
  const discoverQueryEnabled = activeTab === "discover";
  const discoverQueryState = useSourceDiscoverQuery(
    cacheScopeKey,
    discoverQuery,
    discoverQueryEnabled,
  );
  const shelfQuery = useSourceShelfQuery(cacheScopeKey, activeSubId, {
    includeCover: false,
  });

  const subscriptions = subscriptionsQuery.data?.items ?? EMPTY_SUBSCRIPTIONS;
  const discoverItems = discoverQueryState.data?.items ?? EMPTY_DISCOVER_ITEMS;
  const filteredDiscoverItems = useMemo(() => {
    if (discoverSourceTypeFilter === "all") {
      return discoverItems;
    }
    return discoverItems.filter(
      (item) => item.source_type === discoverSourceTypeFilter,
    );
  }, [discoverItems, discoverSourceTypeFilter]);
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
    if (forcedTab) {
      setActiveTab(forcedTab);
    } else {
      setActiveTab(parseSourceTab(params.tab));
    }
    setDiscoverSourceTypeFilter(parseSourceFilter(params.source_type));
    setDiscoverInput(params.q ?? "");
    setDiscoverQuery((params.q ?? "").trim());
  }, [forcedTab, params.q, params.source_type, params.tab]);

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
  }, [activeSubId, activeTab]);

  useEffect(() => {
    setActiveSubId(null);
    setIsSourceMenuOpen(false);
    setOpenDownloadMenuItemId(null);
    setMessage(null);
    setLocalShelfItemCounts({});
  }, [cacheScopeKey]);

  const subscriptionsBySourceId = useMemo(() => {
    const map = new Map<string, SourceSubscriptionItem>();
    for (const item of subscriptions) {
      map.set(item.source_id, item);
    }
    return map;
  }, [subscriptions]);

  const subscribedSourceIds = useMemo(() => {
    return new Set(subscriptions.map((item) => item.source_id));
  }, [subscriptions]);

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
    enabled:
      activeTab === "library" &&
      !isPodcastSourceActive &&
      shelfItems.length > 0,
  });
  const displayShelfItems = useMemo(
    () =>
      mergeShelfItemsWithCoverHydration(
        shelfItems,
        shelfCoverQuery.data?.items ?? EMPTY_SHELF_ITEMS,
      ),
    [shelfCoverQuery.data?.items, shelfItems],
  );

  const { discoverItemCountBySourceId, discoverPreviewCoversBySourceId } =
    useDiscoverSourceMetrics({
      isDiscoverMode: activeTab === "discover",
      effectiveDiscoverItems: discoverItems,
      subscriptionBySourceId: subscriptionsBySourceId,
      cacheScopeKey,
    });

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

  const subscribeMutation = useMutation({
    onMutate: () => {
      setMessage(null);
    },
    mutationFn: (sourceId: string) => {
      setPendingSubscribeSourceId(sourceId);
      return sourcesApi.createSubscription(sourceId);
    },
    onSuccess: async (_data, sourceId) => {
      trackEvent({
        event_name: "sources_subscribe",
        module: "sources",
        action: "subscribe",
        source_type: "source_library",
        content_id: sourceId,
      });
      await refreshAll();
      setMessage("Source subscribed.");
    },
    onError: (error) => {
      setMessage(
        error instanceof Error ? error.message : "Failed to subscribe.",
      );
    },
    onSettled: () => {
      setPendingSubscribeSourceId(null);
    },
  });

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
    activeTab,
    subscriptionsLoading: subscriptionsQuery.isLoading,
    downloadsLoading: downloadsQuery.isLoading,
    discoverLoading: discoverQueryEnabled && discoverQueryState.isLoading,
  });
  const shelfLoading = shelfQuery.isLoading || refreshShelfMutation.isPending;
  const queryError =
    subscriptionsQuery.error ||
    downloadsQuery.error ||
    (activeTab === "discover" ? discoverQueryState.error : null);
  const queryErrorMessage = queryError
    ? queryError instanceof Error
      ? queryError.message
      : "Sources are temporarily unavailable."
    : null;
  const embeddedInTabs = hideBack;
  const visibleSubscribedDiscoverCount = useMemo(
    () =>
      filteredDiscoverItems.filter((item) =>
        subscribedSourceIds.has(item.source_id),
      ).length,
    [filteredDiscoverItems, subscribedSourceIds],
  );
  const discoverCountByType = useMemo(
    () => ({
      all: discoverItems.length,
      reading: discoverItems.filter((item) => item.source_type === "reading")
        .length,
      podcast: discoverItems.filter((item) => item.source_type === "podcast")
        .length,
      audiobook: discoverItems.filter(
        (item) => item.source_type === "audiobook",
      ).length,
    }),
    [discoverItems],
  );
  const headerTitle =
    activeTab === "discover" ? "Discover Sources" : "Source Library";
  const headerDescription =
    activeTab === "discover"
      ? "Search providers, filter source types, and manage subscriptions."
      : "Switch source, refresh shelf, and open learning modes.";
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

      {forcedTab ? null : (
        <SourcesTabRail activeTab={activeTab} onChange={setActiveTab} />
      )}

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
    activeTab === "library" &&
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

              {activeTab === "discover" ? (
                <>
                  <DiscoverControls
                    discoverInput={discoverInput}
                    discoverQuery={discoverQuery}
                    discoverSourceTypeFilter={discoverSourceTypeFilter}
                    discoverCountByType={discoverCountByType}
                    visibleCount={filteredDiscoverItems.length}
                    subscribedCount={visibleSubscribedDiscoverCount}
                    setDiscoverInput={setDiscoverInput}
                    setDiscoverQuery={setDiscoverQuery}
                    setDiscoverSourceTypeFilter={setDiscoverSourceTypeFilter}
                  />

                  <View className="gap-4">
                    {filteredDiscoverItems.length > 0 ? (
                      filteredDiscoverItems.map((item) => {
                        const linkedSubscription = subscriptionsBySourceId.get(
                          item.source_id,
                        );
                        return (
                          <DiscoverSourceCard
                            key={item.source_id}
                            item={item}
                            imageAuthToken={imageAuthToken}
                            linkedSubscription={linkedSubscription}
                            pendingSubscribeSourceId={pendingSubscribeSourceId}
                            pendingUnsubscribeSubscriptionId={
                              pendingUnsubscribeSubscriptionId
                            }
                            previewCoverUrls={
                              discoverPreviewCoversBySourceId[item.source_id]
                            }
                            sourceCount={
                              discoverItemCountBySourceId[item.source_id]
                            }
                            subscribed={subscribedSourceIds.has(item.source_id)}
                            onSubscribe={(sourceId) =>
                              subscribeMutation.mutate(sourceId)
                            }
                            onUnsubscribe={(subscriptionId) =>
                              unsubscribeMutation.mutate(subscriptionId)
                            }
                          />
                        );
                      })
                    ) : (
                      <View style={styles.emptyCard} className="px-4 py-5">
                        <Text className="text-sm text-text-muted">
                          {discoverQuery
                            ? "No sources matched this query. Try clearing search or switching source type."
                            : "No sources in this category."}
                        </Text>
                      </View>
                    )}
                  </View>
                </>
              ) : effectiveSubscriptions.length > 0 ? (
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
                <EmptySourcesPrompt
                  onOpenDiscover={() => {
                    if (forcedTab) {
                      router.push(
                        mobileRoutes.tabSources({ tab: "discover" }) as never,
                      );
                      return;
                    }
                    setActiveTab("discover");
                  }}
                />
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
