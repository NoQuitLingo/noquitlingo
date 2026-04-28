import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  authService,
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Check,
  Download,
  Trash2,
  RefreshCw,
  ShieldCheck,
  BookOpen,
  Headphones,
  MoreHorizontal,
} from "lucide-react-native";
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
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceCoverUrl } from "../sourceCoverUrl";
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
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../styles/surfaces";
import { styles } from "./SourcesScreen.styles";
import {
  EMPTY_DISCOVER_ITEMS,
  EMPTY_DOWNLOAD_ITEMS,
  EMPTY_SHELF_ITEMS,
  EMPTY_SUBSCRIPTIONS,
  type DiscoverSourceFilter,
  type SourceTab,
  formatModeLabel,
  formatShelfItemTime,
  formatSourceTypeLabel,
  getBookMonogram,
  getBookTone,
  getCapabilityRank,
  getDownloadTone,
  getModeIcon,
  getPreferredDownloadMode,
  getSubscriptionLabel,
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
      activeTab === "library" && !isPodcastSourceActive && shelfItems.length > 0,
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
    ).some(
      (item) => item.status === "downloading" || item.status === "queued",
    );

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

  return (
    <SafeAreaView
      edges={hideBack ? ["top", "left", "right"] : undefined}
      className="flex-1 bg-bg-base"
      style={surfaceStyles.page}
    >
      <View style={styles.pageShell}>
        <View style={styles.backgroundGradientTop} />
        <View style={styles.backgroundGradientMiddle} />

        {loading ? (
          <LoadingSourcesCard />
        ) : (
          <View style={styles.foregroundLayer}>
            <ScrollView
              className="flex-1"
              contentContainerStyle={{
                paddingHorizontal: 16,
                paddingTop: embeddedInTabs ? 16 : 12,
                paddingBottom: 140,
              }}
              keyboardShouldPersistTaps="handled"
            >
              {hideBack ? null : <SourcesBackButton onPress={() => router.back()} />}

              <SourcesPageTitle
                title={headerTitle}
                description={headerDescription}
              />

              {forcedTab ? null : (
                <SourcesTabRail activeTab={activeTab} onChange={setActiveTab} />
              )}

              <SourcesMessageBanner message={message ?? queryErrorMessage} />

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
                      filteredDiscoverItems.map((item: SourceDiscoverItem) => {
                        const linkedSubscription = subscriptionsBySourceId.get(
                          item.source_id,
                        );
                        const subscribed = subscribedSourceIds.has(
                          item.source_id,
                        );
                        const isSubscribePending =
                          pendingSubscribeSourceId === item.source_id;
                        const isUnsubscribePending =
                          linkedSubscription !== undefined &&
                          pendingUnsubscribeSubscriptionId ===
                            linkedSubscription.subscription_id;
                        const isActionBusy =
                          isSubscribePending || isUnsubscribePending;
                        const modeOptions = (item.supports || []).filter(
                          (mode) => mode && mode !== item.source_type,
                        );
                        const displayModes = [item.source_type, ...modeOptions]
                          .filter(
                            (mode, index, list) => list.indexOf(mode) === index,
                          )
                          .slice(0, 3);
                        const tone = getBookTone(item.title);
                        const coverImages = (
                          discoverPreviewCoversBySourceId[item.source_id]
                            ?.length
                            ? discoverPreviewCoversBySourceId[item.source_id]
                            : [resolveSourceCoverUrl(item.cover_url)].filter(
                                Boolean,
                              )
                        ) as string[];
                        const stackedCoverImages =
                          coverImages.length >= 3
                            ? coverImages.slice(0, 3)
                            : coverImages.length === 2
                              ? [coverImages[0], coverImages[1], undefined]
                              : coverImages.length === 1
                                ? [undefined, coverImages[0], undefined]
                                : [];
                        const sourceCount =
                          discoverItemCountBySourceId[item.source_id];
                        const glowStyle =
                          item.source_type === "podcast"
                            ? { backgroundColor: "rgba(79, 70, 229, 0.16)" }
                            : item.source_type === "audiobook"
                              ? { backgroundColor: "rgba(180, 125, 38, 0.14)" }
                              : { backgroundColor: "rgba(28, 28, 30, 0.08)" };

                        return (
                          <View
                            key={item.source_id}
                            style={styles.discoverDeckCard}
                            className="p-5"
                          >
                            <View
                              style={[styles.discoverCardGlow, glowStyle]}
                            />

                            <View className="flex-row items-center justify-between">
                              <View
                                className="flex-row items-center"
                                style={[
                                  styles.subtleBadge,
                                  styles.discoverSourceBadge,
                                ]}
                              >
                                <Text className="text-[11px] font-semibold text-text-secondary">
                                  {formatSourceTypeLabel(item.source_type)}
                                </Text>
                              </View>
                              <View
                                className="flex-row items-center"
                                style={[
                                  styles.subtleBadge,
                                  styles.discoverSourceBadge,
                                ]}
                              >
                                <Text className="text-[11px] font-semibold text-text-secondary">
                                  {typeof sourceCount === "number"
                                    ? sourceCount.toLocaleString()
                                    : sourceCount === undefined
                                      ? "..."
                                      : "--"}
                                </Text>
                              </View>
                            </View>

                            <View className="mt-4 items-center">
                              <Text className="text-[28px] leading-9 text-text-primary font-serif font-bold text-center">
                                {item.title}
                              </Text>
                              <Text className="mt-2 text-sm leading-6 text-text-muted text-center">
                                {item.summary || "No summary available."}
                              </Text>
                            </View>

                            <View className="mt-5 flex-row items-start justify-center gap-5">
                              {displayModes.map((mode) => {
                                const ModeIcon = getModeIcon(mode);
                                return (
                                  <View
                                    key={`${item.source_id}-${mode}`}
                                    className="items-center"
                                    style={{ width: 78 }}
                                  >
                                    <ModeIcon size={18} color="#4b5563" />
                                    <Text className="mt-1 text-[11px] text-text-secondary text-center font-medium">
                                      {formatModeLabel(mode)}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>

                            <TouchableOpacity
                              className="mt-5 w-full rounded-xl px-4 py-3 items-center justify-center"
                              style={
                                subscribed
                                  ? styles.neutralBorderSurface
                                  : styles.tabPillActive
                              }
                              disabled={
                                isActionBusy ||
                                (subscribed && !linkedSubscription)
                              }
                              onPress={() => {
                                if (subscribed) {
                                  if (!linkedSubscription) return;
                                  unsubscribeMutation.mutate(
                                    linkedSubscription.subscription_id,
                                  );
                                  return;
                                }
                                subscribeMutation.mutate(item.source_id);
                              }}
                            >
                              <Text
                                className={`text-sm font-semibold ${
                                  subscribed
                                    ? "text-text-secondary"
                                    : "text-text-inverse"
                                }`}
                              >
                                {subscribed ? "Subscribed" : "Subscribe"}
                              </Text>
                            </TouchableOpacity>

                            <View
                              className="mt-6"
                              style={styles.coverStackFrame}
                            >
                              {[
                                {
                                  left: 24,
                                  top: 18,
                                  width: 76,
                                  height: 92,
                                  rotate: "-11deg",
                                  opacity: 0.92,
                                },
                                {
                                  left: 92,
                                  top: 6,
                                  width: 86,
                                  height: 102,
                                  rotate: "0deg",
                                  opacity: 1,
                                },
                                {
                                  left: 168,
                                  top: 18,
                                  width: 76,
                                  height: 92,
                                  rotate: "11deg",
                                  opacity: 0.92,
                                },
                              ].map((card, coverIndex) => {
                                const isPrimary = coverIndex === 1;
                                const imageUrl = stackedCoverImages[coverIndex];
                                return (
                                  <View
                                    key={`${item.source_id}-cover-${coverIndex}`}
                                    style={[
                                      styles.coverStackCard,
                                      {
                                        left: card.left,
                                        top: card.top,
                                        width: card.width,
                                        height: card.height,
                                        opacity: card.opacity,
                                        transform: [{ rotate: card.rotate }],
                                        backgroundColor: tone.cover,
                                      },
                                    ]}
                                  >
                                    {imageUrl ? (
                                      <Image
                                        source={buildSourceCoverImageSource(
                                          imageUrl,
                                          imageAuthToken,
                                        )}
                                        style={styles.coverMediaFill}
                                        resizeMode="cover"
                                      />
                                    ) : (
                                      <>
                                        <View
                                          style={{
                                            position: "absolute",
                                            left: 0,
                                            top: 0,
                                            bottom: 0,
                                            width: 10,
                                            backgroundColor: tone.spine,
                                          }}
                                        />
                                        <View
                                          className="absolute left-3 right-2 top-3 rounded-md border border-white/35 bg-white/15 px-2 py-2"
                                          style={nativeWindFallbacks.whiteOverlay}
                                        >
                                          <Text
                                            className="text-[9px] font-bold leading-3"
                                            style={{ color: tone.text }}
                                            numberOfLines={2}
                                          >
                                            {item.title}
                                          </Text>
                                        </View>
                                      </>
                                    )}
                                    <View style={styles.coverStackOverlay} />
                                    <Text
                                      className="absolute left-3 bottom-3 text-lg font-bold"
                                      style={{ color: tone.text }}
                                    >
                                      {getBookMonogram(item.title)}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>
                          </View>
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
                  <View style={styles.elevatedGlassCard} className="mb-5 p-4">
                    <Text className="mb-2 text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
                      Active Source
                    </Text>

                    <TouchableOpacity
                      className="w-full px-3 py-3"
                      style={styles.selectorButton}
                      onPress={() => setIsSourceMenuOpen((prev) => !prev)}
                    >
                      <View className="pr-6">
                        <Text
                          className="text-sm font-semibold text-text-primary"
                          numberOfLines={1}
                        >
                          {activeSub?.title ?? "Select source"}
                        </Text>
                        <Text
                          className="mt-0.5 text-xs text-text-muted"
                          numberOfLines={1}
                        >
                          {activeSourceSummary}
                        </Text>
                      </View>
                      <ChevronDown
                        size={16}
                        color="#6b7280"
                        style={{
                          position: "absolute",
                          right: 12,
                          top: "50%",
                          transform: [
                            { translateY: -8 },
                            { rotate: isSourceMenuOpen ? "180deg" : "0deg" },
                          ],
                        }}
                      />
                    </TouchableOpacity>

                    {isSourceMenuOpen ? (
                      <View style={styles.selectorMenu} className="mt-2 p-1.5">
                        {effectiveSubscriptions.map((sub) => {
                          const active = sub.subscription_id === activeSubId;
                          return (
                            <TouchableOpacity
                              key={sub.subscription_id}
                              className="mb-1 rounded-xl border px-3 py-2 last:mb-0"
                              style={
                                active
                                  ? styles.selectorMenuItemActive
                                  : styles.selectorMenuItemInactive
                              }
                              onPress={() => {
                                setActiveSubId(sub.subscription_id);
                                setIsSourceMenuOpen(false);
                              }}
                            >
                              <View className="flex-row items-center justify-between gap-2">
                                <Text
                                  className="flex-1 text-sm font-semibold text-text-primary"
                                  numberOfLines={1}
                                >
                                  {getSubscriptionLabel(sub)}
                                </Text>
                                <View
                                  style={[
                                    styles.subtleBadge,
                                    styles.discoverSourceBadge,
                                  ]}
                                >
                                  <Text className="text-[10px] uppercase text-text-muted">
                                    {formatSourceTypeLabel(sub.source_type)}
                                  </Text>
                                </View>
                              </View>
                              {sub.summary ? (
                                <Text
                                  className="mt-1 text-xs text-text-muted"
                                  numberOfLines={1}
                                >
                                  {sub.summary}
                                </Text>
                              ) : null}
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    ) : null}

                    {!isPodcastSourceActive ? (
                      <TouchableOpacity
                        disabled={
                          activeSubId === null || refreshShelfMutation.isPending
                        }
                        className="self-start mt-3 flex-row items-center rounded-full px-5"
                        style={[
                          styles.refreshButton,
                          styles.libraryRefreshButton,
                          activeSubId === null || refreshShelfMutation.isPending
                            ? styles.primaryButtonDisabled
                            : undefined,
                        ]}
                        onPress={() => {
                          if (activeSubId !== null) {
                            refreshShelfMutation.mutate(activeSubId);
                          }
                        }}
                      >
                        <RefreshCw size={14} color="#ffffff" />
                        <Text className="ml-2 text-sm font-semibold text-text-inverse">
                          Refresh Shelf
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>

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
                  ) : shelfLoading && displayShelfItems.length === 0 ? (
                    <View
                      style={styles.glassCard}
                      className="items-center px-4 py-6"
                    >
                      <ActivityIndicator size="small" color="#1b1f24" />
                      <Text className="mt-3 text-sm text-text-muted">
                        Loading shelf items...
                      </Text>
                    </View>
                  ) : displayShelfItems.length === 0 ? (
                    <View style={styles.emptyCard} className="px-4 py-5">
                      <Text className="text-sm text-text-muted">
                        No items in this source shelf yet.
                      </Text>
                    </View>
                  ) : (
                    <View>
                      {shelfLoading ? (
                        <View
                          style={styles.libraryBackgroundBadge}
                          className="mb-3"
                        >
                          <ActivityIndicator size="small" color="#6b7280" />
                          <Text className="ml-2 text-xs font-medium text-text-muted">
                            Updating shelf in background...
                          </Text>
                        </View>
                      ) : null}

                      <View style={styles.libraryGrid}>
                        {displayShelfItems.map((item) => {
                          const sortedEntries = Object.entries(
                            item.mode_capabilities ?? {},
                          ).sort((a, b) => {
                            const rankDiff =
                              getCapabilityRank(b[1]) - getCapabilityRank(a[1]);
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
                          const downloadMode =
                            primaryNativeMode ??
                            getPreferredDownloadMode(
                              item,
                              activeSub?.source_type,
                            ) ??
                            undefined;
                          const hasDownloadableNative = Boolean(
                            (item.resources?.native || []).some((resource) =>
                              Boolean(
                                resource.download_url &&
                                resource.download_url.trim().length > 0,
                              ),
                            ),
                          );
                          const tone = getBookTone(item.title);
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
                            Boolean(downloadMode) && hasDownloadableNative;
                          const canDownloadNow =
                            canTriggerDownload &&
                            !isDownloading &&
                            download?.status !== "completed";
                          const coverImageUrl = resolveSourceCoverUrl(
                            item.cover_url,
                          );
                          const CoverFallbackIcon =
                            activeSub?.source_type === "audiobook"
                              ? Headphones
                              : BookOpen;
                          const progressPercent =
                            isDownloading &&
                            download?.total_bytes &&
                            download.total_bytes > 0
                              ? Math.min(
                                  100,
                                  Math.max(
                                    0,
                                    (download.progress_bytes /
                                      download.total_bytes) *
                                      100,
                                  ),
                                )
                              : 0;

                          return (
                            <View
                              key={item.item_db_id}
                              style={[
                                styles.libraryGridCell,
                                isDownloadMenuOpen
                                  ? styles.libraryGridCellRaised
                                  : undefined,
                              ]}
                            >
                              <View
                                style={styles.libraryItemShell}
                                className="p-3"
                              >
                                <View className="relative">
                                  <View
                                    className="overflow-hidden rounded-[20px] border"
                                    style={[
                                      styles.libraryItemCover,
                                      { backgroundColor: tone.cover },
                                    ]}
                                  >
                                    {coverImageUrl ? (
                                      <Image
                                        source={buildSourceCoverImageSource(
                                          coverImageUrl,
                                          imageAuthToken,
                                        )}
                                        style={styles.coverMediaFill}
                                        resizeMode="cover"
                                      />
                                    ) : (
                                      <>
                                        <View
                                          style={{
                                            position: "absolute",
                                            left: 0,
                                            top: 0,
                                            bottom: 0,
                                            width: 14,
                                            backgroundColor: tone.spine,
                                          }}
                                        />
                                        <View
                                          className="absolute inset-x-4 top-6 items-center rounded-xl border px-3 py-3"
                                          style={
                                            styles.libraryCoverFallbackPanel
                                          }
                                        >
                                          <CoverFallbackIcon
                                            size={18}
                                            color={tone.text}
                                          />
                                          <Text
                                            className="mt-2 text-center text-[10px] font-semibold leading-4"
                                            style={{ color: tone.text }}
                                            numberOfLines={2}
                                          >
                                            {item.title}
                                          </Text>
                                        </View>
                                      </>
                                    )}

                                    <View
                                      style={{
                                        ...StyleSheet.absoluteFillObject,
                                        backgroundColor:
                                          "rgba(27, 31, 36, 0.14)",
                                      }}
                                    />

                                    <Text
                                      className="absolute bottom-3 left-3 text-lg font-bold"
                                      style={{ color: tone.text }}
                                    >
                                      {getBookMonogram(item.title)}
                                    </Text>

                                    {download ? (
                                      <View
                                        className="absolute left-3 top-3 rounded-full border px-2.5 py-1"
                                        style={styles.libraryStatusBadge}
                                      >
                                        <Text
                                          className={`text-[10px] font-semibold uppercase ${getDownloadTone(download.status)}`}
                                        >
                                          {download.status}
                                        </Text>
                                      </View>
                                    ) : null}

                                    <View style={styles.libraryCoverButtonRow}>
                                      <TouchableOpacity
                                        style={[
                                          styles.coverActionButton,
                                          download?.status === "completed"
                                            ? styles.coverActionButtonCompleted
                                            : isDownloading
                                              ? styles.coverActionButtonBusy
                                              : needsRetry
                                                ? styles.subtleWarningChip
                                                : undefined,
                                        ]}
                                        disabled={!canDownloadNow}
                                        onPress={() => {
                                          if (!downloadMode) {
                                            return;
                                          }
                                          void startDownload(
                                            item.item_db_id,
                                            downloadMode,
                                          );
                                        }}
                                      >
                                        {isDownloading ? (
                                          <ActivityIndicator
                                            size="small"
                                            color="#4f46e5"
                                          />
                                        ) : download?.status === "completed" ? (
                                          <Check size={16} color="#16a34a" />
                                        ) : (
                                          <Download size={15} color="#ffffff" />
                                        )}
                                      </TouchableOpacity>

                                      <TouchableOpacity
                                        style={styles.libraryMenuButton}
                                        onPress={() => {
                                          setOpenDownloadMenuItemId((prev) =>
                                            prev === item.item_db_id
                                              ? null
                                              : item.item_db_id,
                                          );
                                        }}
                                      >
                                        <MoreHorizontal
                                          size={15}
                                          color="#ffffff"
                                        />
                                      </TouchableOpacity>
                                    </View>

                                    {progressPercent > 0 ? (
                                      <View className="absolute inset-x-0 bottom-0">
                                        <View style={styles.progressTrack}>
                                          <View
                                            style={[
                                              styles.progressFill,
                                              { width: `${progressPercent}%` },
                                            ]}
                                          />
                                        </View>
                                      </View>
                                    ) : null}
                                  </View>

                                  {isDownloadMenuOpen ? (
                                    <View
                                      style={styles.libraryDownloadMenu}
                                      className="p-1.5"
                                    >
                                      {download?.last_error ? (
                                        <Text className="px-2 pb-1 text-xs text-accent-danger">
                                          {download.last_error}
                                        </Text>
                                      ) : null}

                                      {canTriggerDownload ? (
                                        <TouchableOpacity
                                          className="flex-row items-center justify-between"
                                          style={styles.libraryDownloadMenuItem}
                                          disabled={isDownloading}
                                          onPress={() => {
                                            if (!downloadMode) {
                                              return;
                                            }
                                            void startDownload(
                                              item.item_db_id,
                                              downloadMode,
                                            );
                                          }}
                                        >
                                          <Text className="text-sm text-text-primary">
                                            {download?.status === "completed"
                                              ? "Re-download"
                                              : needsRetry
                                                ? "Retry download"
                                                : "Download"}
                                          </Text>
                                          <Download size={14} color="#1b1f24" />
                                        </TouchableOpacity>
                                      ) : null}

                                      {download ? (
                                        <>
                                          <TouchableOpacity
                                            className="flex-row items-center justify-between"
                                            style={
                                              styles.libraryDownloadMenuItem
                                            }
                                            onPress={() =>
                                              verifyDownloadMutation.mutate(
                                                download.download_id,
                                              )
                                            }
                                          >
                                            <Text className="text-sm text-text-secondary">
                                              Check file
                                            </Text>
                                            <ShieldCheck
                                              size={14}
                                              color="#6b7280"
                                            />
                                          </TouchableOpacity>
                                          <TouchableOpacity
                                            className="flex-row items-center justify-between"
                                            style={
                                              styles.libraryDownloadMenuItem
                                            }
                                            onPress={() =>
                                              deleteDownloadMutation.mutate(
                                                download.download_id,
                                              )
                                            }
                                          >
                                            <Text className="text-sm text-text-secondary">
                                              Delete local file
                                            </Text>
                                            <Trash2 size={14} color="#6b7280" />
                                          </TouchableOpacity>
                                        </>
                                      ) : null}

                                      {!download && !canTriggerDownload ? (
                                        <Text className="px-2 py-1 text-xs text-text-muted">
                                          No download actions available.
                                        </Text>
                                      ) : null}
                                    </View>
                                  ) : null}
                                </View>

                                <View className="mt-3">
                                  <Text
                                    className="text-sm font-semibold leading-5 text-text-primary"
                                    numberOfLines={2}
                                  >
                                    {item.title}
                                  </Text>
                                  <Text className="mt-1 text-xs text-text-muted">
                                    {formatShelfItemTime(item, download)}
                                  </Text>

                                  <Text className="mt-3 text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
                                    Open In
                                  </Text>
                                  {actionableEntries.length > 0 ? (
                                    <View className="mt-2 flex-row flex-wrap gap-1.5">
                                      {actionableEntries.map(
                                        ([mode, capability]) => (
                                          <TouchableOpacity
                                            key={`${item.item_db_id}-${mode}`}
                                            className="rounded-full border px-2.5 py-1"
                                            style={
                                              capability === "native"
                                                ? styles.modeChipNative
                                                : styles.modeChipFallback
                                            }
                                            onPress={() =>
                                              void openItem(
                                                item.item_db_id,
                                                mode,
                                              )
                                            }
                                          >
                                            <Text
                                              className={`text-[10px] font-semibold ${
                                                capability === "native"
                                                  ? "text-text-primary"
                                                  : "text-text-secondary"
                                              }`}
                                              numberOfLines={1}
                                            >
                                              {formatModeLabel(mode)}
                                            </Text>
                                          </TouchableOpacity>
                                        ),
                                      )}
                                    </View>
                                  ) : (
                                    <Text className="mt-1 text-xs text-text-muted">
                                      No available mode.
                                    </Text>
                                  )}
                                </View>
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    </View>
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
