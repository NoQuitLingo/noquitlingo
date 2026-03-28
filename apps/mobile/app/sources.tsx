import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@nce/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  Download,
  ExternalLink,
  Trash2,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react-native";
import { mapBackendRouteToMobile } from "../src/utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../src/utils/analyticsTracker";

type SourceTab = "discover" | "library";
type DiscoverSourceFilter = "all" | "reading" | "podcast" | "audiobook";

const DISCOVER_FILTERS: Array<{
  id: DiscoverSourceFilter;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "reading", label: "Reading" },
  { id: "podcast", label: "Podcast" },
  { id: "audiobook", label: "Audiobook" },
];

const parseSourceFilter = (value?: string): DiscoverSourceFilter => {
  if (value === "reading" || value === "podcast" || value === "audiobook") {
    return value;
  }
  return "all";
};

const parseSourceTab = (value?: string): SourceTab =>
  value === "library" ? "library" : "discover";

const isBuiltinLocalSource = (sourceId: string) =>
  sourceId.startsWith("builtin:") && sourceId.endsWith(":local");

const statusRank = (status: string) => {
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

const getDownloadTone = (status: string) => {
  if (status === "completed") return "text-accent-primary";
  if (status === "downloading" || status === "queued")
    return "text-accent-info";
  if (status === "failed" || status === "missing") return "text-accent-danger";
  return "text-text-muted";
};

const getSubscriptionLabel = (sub: SourceSubscriptionItem) => {
  if (isBuiltinLocalSource(sub.source_id)) {
    return `${sub.title} (local)`;
  }
  return sub.title;
};

const styles = StyleSheet.create({
  embeddedCardShell: {
    backgroundColor: "rgba(249, 250, 251, 0.96)",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "#e8ebf0",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  embeddedInputShell: {
    backgroundColor: "rgba(249, 250, 251, 0.98)",
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#e8ebf0",
  },
});

export function SourcesScreen({
  forcedTab,
  hideBack = false,
}: {
  forcedTab?: SourceTab;
  hideBack?: boolean;
} = {}) {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string; source_type?: string }>();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<SourceTab>(
    () => forcedTab ?? parseSourceTab(params.tab),
  );
  const [discoverInput, setDiscoverInput] = useState("");
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverSourceTypeFilter, setDiscoverSourceTypeFilter] =
    useState<DiscoverSourceFilter>(() => parseSourceFilter(params.source_type));
  const [activeSubId, setActiveSubId] = useState<number | null>(null);
  const [startingDownloadItemIds, setStartingDownloadItemIds] = useState<
    Set<number>
  >(new Set());

  useEffect(() => {
    trackScreenView("sources", {
      initial_tab: activeTab,
      source_filter: discoverSourceTypeFilter,
    });
  }, [activeTab, discoverSourceTypeFilter]);

  const subscriptionsQuery = useQuery({
    queryKey: ["mobile-sources", "subscriptions"],
    queryFn: () => sourcesApi.listSubscriptions(),
  });

  const downloadsQuery = useQuery({
    queryKey: ["mobile-sources", "downloads"],
    queryFn: () => sourcesApi.listDownloads(),
  });

  const discoverQueryState = useQuery({
    queryKey: ["mobile-sources", "discover", discoverQuery.trim()],
    queryFn: () =>
      sourcesApi.discoverSources(discoverQuery.trim() || undefined),
  });

  const shelfQuery = useQuery({
    queryKey: ["mobile-sources", "shelf", activeSubId],
    queryFn: () => sourcesApi.getShelf(activeSubId as number),
    enabled: activeSubId !== null,
  });

  const subscriptions = subscriptionsQuery.data?.items ?? [];
  const discoverItems = discoverQueryState.data?.items ?? [];
  const filteredDiscoverItems = useMemo(() => {
    if (discoverSourceTypeFilter === "all") {
      return discoverItems;
    }
    return discoverItems.filter(
      (item) => item.source_type === discoverSourceTypeFilter,
    );
  }, [discoverItems, discoverSourceTypeFilter]);
  const shelfItems = shelfQuery.data?.items ?? [];

  useEffect(() => {
    if (forcedTab) {
      setActiveTab(forcedTab);
    } else {
      setActiveTab(parseSourceTab(params.tab));
    }
    setDiscoverSourceTypeFilter(parseSourceFilter(params.source_type));
  }, [forcedTab, params.source_type, params.tab]);

  useEffect(() => {
    if (subscriptions.length === 0) {
      setActiveSubId(null);
      return;
    }
    const currentExists = subscriptions.some(
      (item) => item.subscription_id === activeSubId,
    );
    if (!currentExists) {
      setActiveSubId(subscriptions[0].subscription_id);
    }
  }, [activeSubId, subscriptions]);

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

  const downloadByItemId = useMemo(() => {
    const map = new Map<number, SourceDownloadItem>();
    for (const item of downloadsQuery.data?.items ?? []) {
      const existing = map.get(item.item_db_id);
      if (!existing || statusRank(item.status) > statusRank(existing.status)) {
        map.set(item.item_db_id, item);
      }
    }
    return map;
  }, [downloadsQuery.data?.items]);

  useEffect(() => {
    const hasInFlightDownloads = (downloadsQuery.data?.items ?? []).some(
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
        queryKey: ["mobile-sources", "subscriptions"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["mobile-sources", "discover"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["mobile-sources", "downloads"],
      }),
      queryClient.invalidateQueries({ queryKey: ["mobile-sources", "shelf"] }),
    ]);
  };

  const subscribeMutation = useMutation({
    mutationFn: (sourceId: string) => sourcesApi.createSubscription(sourceId),
    onSuccess: async (_data, sourceId) => {
      trackEvent({
        event_name: "sources_subscribe",
        module: "sources",
        action: "subscribe",
        source_type: "source_library",
        content_id: sourceId,
      });
      await refreshAll();
    },
    onError: (error) => {
      Alert.alert(
        "Subscribe failed",
        error instanceof Error ? error.message : "Failed to subscribe.",
      );
    },
  });

  const unsubscribeMutation = useMutation({
    mutationFn: (subscriptionId: number) =>
      sourcesApi.deleteSubscription(subscriptionId),
    onSuccess: async (_data, subscriptionId) => {
      trackEvent({
        event_name: "sources_unsubscribe",
        module: "sources",
        action: "unsubscribe",
        source_type: "source_library",
        content_id: String(subscriptionId),
      });
      await refreshAll();
    },
    onError: (error) => {
      Alert.alert(
        "Unsubscribe failed",
        error instanceof Error ? error.message : "Failed to unsubscribe.",
      );
    },
  });

  const refreshShelfMutation = useMutation({
    mutationFn: (subscriptionId: number) =>
      sourcesApi.refreshShelf(subscriptionId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["mobile-sources", "shelf", activeSubId],
      });
    },
    onError: (error) => {
      Alert.alert(
        "Refresh failed",
        error instanceof Error ? error.message : "Failed to refresh shelf.",
      );
    },
  });

  const verifyDownloadMutation = useMutation({
    mutationFn: (downloadId: number) =>
      sourcesApi.verifyDownload(downloadId, true),
    onSuccess: async () => {
      await downloadsQuery.refetch();
    },
    onError: (error) => {
      Alert.alert(
        "Verify failed",
        error instanceof Error ? error.message : "Failed to verify download.",
      );
    },
  });

  const deleteDownloadMutation = useMutation({
    mutationFn: (downloadId: number) => sourcesApi.deleteDownload(downloadId),
    onSuccess: async () => {
      await downloadsQuery.refetch();
    },
    onError: (error) => {
      Alert.alert(
        "Remove failed",
        error instanceof Error ? error.message : "Failed to remove download.",
      );
    },
  });

  const openItem = async (itemDbId: number, mode: string) => {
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
      Alert.alert(
        "Open failed",
        error instanceof Error ? error.message : "Failed to open content.",
      );
    }
  };

  const startDownload = async (itemDbId: number) => {
    try {
      setStartingDownloadItemIds((prev) => {
        const next = new Set(prev);
        next.add(itemDbId);
        return next;
      });
      await sourcesApi.startDownload(itemDbId);
      await downloadsQuery.refetch();
      trackEvent({
        event_name: "sources_start_download",
        module: "sources",
        action: "start_download",
        source_type: "source_library",
        content_id: String(itemDbId),
      });
    } catch (error) {
      trackEvent({
        event_name: "sources_start_download_failed",
        module: "sources",
        action: "start_download",
        source_type: "source_library",
        content_id: String(itemDbId),
        success: false,
      });
      Alert.alert(
        "Download failed",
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

  const loading =
    subscriptionsQuery.isLoading ||
    downloadsQuery.isLoading ||
    discoverQueryState.isLoading;
  const embeddedInTabs = hideBack;

  return (
    <SafeAreaView
      edges={hideBack ? ["top", "left", "right"] : undefined}
      className="flex-1 bg-bg-base"
    >
      <View
        className={`h-14 flex-row items-center px-4 bg-bg-surface ${
          embeddedInTabs ? "" : "border-b border-border-default"
        }`}
      >
        {hideBack ? null : (
          <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
            <ChevronLeft color="#4b5563" size={22} />
          </TouchableOpacity>
        )}
        <Text
          className={`text-text-primary font-bold text-base ${
            hideBack ? "" : "ml-2"
          }`}
        >
          Source Library
        </Text>
      </View>

      <View
        className={`px-4 pt-3 pb-2 border-b border-border-default bg-bg-surface ${
          forcedTab ? "hidden" : ""
        }`}
      >
        <View className="flex-row gap-2">
          <TouchableOpacity
            className={`px-3 py-2 rounded-lg border ${
              activeTab === "discover"
                ? "bg-accent-primary/10 border-accent-primary"
                : "bg-bg-elevated border-border-default"
            }`}
            onPress={() => setActiveTab("discover")}
          >
            <Text
              className={`text-xs font-bold uppercase ${
                activeTab === "discover"
                  ? "text-accent-primary"
                  : "text-text-muted"
              }`}
            >
              Discover
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className={`px-3 py-2 rounded-lg border ${
              activeTab === "library"
                ? "bg-accent-info/10 border-accent-info"
                : "bg-bg-elevated border-border-default"
            }`}
            onPress={() => setActiveTab("library")}
          >
            <Text
              className={`text-xs font-bold uppercase ${
                activeTab === "library" ? "text-accent-info" : "text-text-muted"
              }`}
            >
              Library
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {loading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color="#1b1f24" />
        </View>
      ) : activeTab === "discover" ? (
        <ScrollView
          className="flex-1"
          contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        >
          <View
            className="bg-bg-surface rounded-xl border border-border-default px-3 mb-3 flex-row items-center"
            style={embeddedInTabs ? styles.embeddedInputShell : undefined}
          >
            <Search size={16} color="#6b7280" />
            <TextInput
              className="flex-1 ml-2 text-text-primary h-10"
              placeholder="Search source providers..."
              placeholderTextColor="#6b7280"
              value={discoverInput}
              onChangeText={setDiscoverInput}
              onSubmitEditing={() => setDiscoverQuery(discoverInput.trim())}
              returnKeyType="search"
            />
            <TouchableOpacity
              className="px-2 py-1"
              onPress={() => setDiscoverQuery(discoverInput.trim())}
            >
              <Text className="text-accent-primary text-xs font-bold uppercase">
                Go
              </Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            className="mb-3"
            contentContainerStyle={{ paddingRight: 8 }}
          >
            {DISCOVER_FILTERS.map((filter) => {
              const active = discoverSourceTypeFilter === filter.id;
              return (
                <TouchableOpacity
                  key={filter.id}
                  className={`mr-2 px-3 py-2 rounded-full border ${
                    active
                      ? "bg-accent-info/12 border-accent-info/35"
                      : embeddedInTabs
                        ? "bg-bg-surface border-border-subtle"
                        : "bg-bg-surface border-border-default"
                  }`}
                  onPress={() => setDiscoverSourceTypeFilter(filter.id)}
                >
                  <Text
                    className={`text-[11px] font-bold uppercase ${
                      active ? "text-accent-info" : "text-text-secondary"
                    }`}
                  >
                    {filter.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {filteredDiscoverItems.map((item: SourceDiscoverItem) => {
            const subscribed = subscribedSourceIds.has(item.source_id);
            const linkedSubscription = subscriptionsBySourceId.get(
              item.source_id,
            );
            return (
              <View
                key={item.source_id}
                className="bg-bg-surface rounded-xl border border-border-default p-4 mb-3"
                style={embeddedInTabs ? styles.embeddedCardShell : undefined}
              >
                <View className="flex-row items-start justify-between mb-1 gap-2">
                  <Text className="text-text-primary font-semibold flex-1">
                    {item.title}
                  </Text>
                  <Text className="text-text-muted text-[10px] uppercase">
                    {item.source_type}
                  </Text>
                </View>
                {item.summary ? (
                  <Text className="text-text-secondary text-xs mb-2">
                    {item.summary}
                  </Text>
                ) : null}
                <View className="flex-row flex-wrap gap-2 mb-3">
                  {(item.supports || []).slice(0, 4).map((mode) => (
                    <View
                      key={`${item.source_id}-${mode}`}
                      className="px-2 py-0.5 rounded bg-accent-primary/15"
                    >
                      <Text className="text-accent-primary text-[10px] font-bold uppercase">
                        {mode}
                      </Text>
                    </View>
                  ))}
                </View>
                <View className="flex-row gap-2">
                  <TouchableOpacity
                    disabled={subscribed || subscribeMutation.isPending}
                    className={`px-3 py-2 rounded-lg ${
                      subscribed ? "bg-bg-elevated" : "bg-accent-primary/15"
                    }`}
                    onPress={() => subscribeMutation.mutate(item.source_id)}
                  >
                    <Text
                      className={`text-xs font-bold uppercase ${
                        subscribed ? "text-text-muted" : "text-accent-primary"
                      }`}
                    >
                      {subscribed ? "Subscribed" : "Subscribe"}
                    </Text>
                  </TouchableOpacity>
                  {linkedSubscription ? (
                    <TouchableOpacity
                      disabled={unsubscribeMutation.isPending}
                      className={`px-3 py-2 rounded-lg bg-bg-elevated ${
                        embeddedInTabs
                          ? "border border-border-subtle"
                          : "border border-border-default"
                      }`}
                      onPress={() =>
                        unsubscribeMutation.mutate(
                          linkedSubscription.subscription_id,
                        )
                      }
                    >
                      <Text className="text-text-secondary text-xs font-bold uppercase">
                        Unsubscribe
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            );
          })}

          {filteredDiscoverItems.length === 0 ? (
            <View
              className={`bg-bg-surface border border-dashed rounded-2xl p-4 ${
                embeddedInTabs
                  ? "border-border-subtle"
                  : "border-border-default"
              }`}
            >
              <Text className="text-text-muted">
                No discover sources found for this filter.
              </Text>
            </View>
          ) : null}
        </ScrollView>
      ) : (
        <View className="flex-1">
          {subscriptions.length > 0 ? (
            <>
              <ScrollView
                horizontal
                className={`max-h-16 ${
                  embeddedInTabs ? "" : "border-b border-border-default"
                }`}
                contentContainerStyle={{
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  gap: 8,
                }}
                showsHorizontalScrollIndicator={false}
              >
                {subscriptions.map((sub) => {
                  const active = sub.subscription_id === activeSubId;
                  return (
                    <TouchableOpacity
                      key={sub.subscription_id}
                      className={`px-3 py-2 rounded-full border ${
                        active
                          ? "bg-accent-info/15 border-accent-info"
                          : embeddedInTabs
                            ? "bg-bg-surface border-border-subtle"
                            : "bg-bg-surface border-border-default"
                      }`}
                      onPress={() => setActiveSubId(sub.subscription_id)}
                    >
                      <Text
                        className={`text-xs font-bold ${
                          active ? "text-accent-info" : "text-text-secondary"
                        }`}
                      >
                        {getSubscriptionLabel(sub)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <View
                className={`px-4 py-3 bg-bg-surface ${
                  embeddedInTabs ? "" : "border-b border-border-default"
                }`}
              >
                <TouchableOpacity
                  disabled={
                    activeSubId === null || refreshShelfMutation.isPending
                  }
                  className="self-start flex-row items-center px-3 py-2 rounded-lg bg-accent-primary/15 border border-accent-primary/30"
                  onPress={() => {
                    if (activeSubId !== null) {
                      refreshShelfMutation.mutate(activeSubId);
                    }
                  }}
                >
                  <RefreshCw size={14} color="#1b1f24" />
                  <Text className="text-accent-primary text-xs font-bold uppercase ml-2">
                    Refresh Shelf
                  </Text>
                </TouchableOpacity>
              </View>

              <ScrollView
                className="flex-1"
                contentContainerStyle={{ padding: 16, paddingBottom: 140 }}
              >
                {shelfItems.map((item) => {
                  const entries = Object.entries(item.mode_capabilities ?? {});
                  const download =
                    downloadByItemId.get(item.item_db_id) ?? null;
                  const isStarting = startingDownloadItemIds.has(
                    item.item_db_id,
                  );
                  const isDownloadBusy =
                    isStarting ||
                    download?.status === "downloading" ||
                    download?.status === "queued";
                  const canDownload = Boolean(
                    (item.resources?.native || []).some((resource) =>
                      Boolean(
                        resource.download_url &&
                        resource.download_url.trim().length > 0,
                      ),
                    ),
                  );
                  return (
                    <View
                      key={item.item_db_id}
                      className="bg-bg-surface rounded-xl border border-border-default p-4 mb-3"
                      style={
                        embeddedInTabs ? styles.embeddedCardShell : undefined
                      }
                    >
                      <View className="flex-row items-center justify-between gap-2 mb-1">
                        <Text className="text-text-primary font-semibold flex-1">
                          {item.title}
                        </Text>
                        {download ? (
                          <Text
                            className={`text-[10px] font-bold uppercase ${getDownloadTone(download.status)}`}
                          >
                            {download.status}
                          </Text>
                        ) : null}
                      </View>

                      {item.summary ? (
                        <Text className="text-text-secondary text-xs mb-2">
                          {item.summary}
                        </Text>
                      ) : null}

                      <View className="flex-row flex-wrap gap-2 mb-2">
                        {entries.map(([mode, capability]) => (
                          <TouchableOpacity
                            key={`${item.item_db_id}-${mode}`}
                            disabled={capability === "unsupported"}
                            className={`px-2.5 py-1.5 rounded-lg border ${
                              capability === "unsupported"
                                ? embeddedInTabs
                                  ? "bg-bg-elevated border-border-subtle"
                                  : "bg-bg-elevated border-border-default"
                                : capability === "derivable"
                                  ? "bg-accent-warning/10 border-accent-warning/30"
                                  : "bg-accent-info/10 border-accent-info/30"
                            }`}
                            onPress={() => void openItem(item.item_db_id, mode)}
                          >
                            <View className="flex-row items-center">
                              <ExternalLink size={12} color="#3B82F6" />
                              <Text className="ml-1 text-[11px] font-bold text-text-primary uppercase">
                                {mode}
                              </Text>
                            </View>
                          </TouchableOpacity>
                        ))}
                      </View>

                      {download?.total_bytes && download.total_bytes > 0 ? (
                        <View className="mt-1 mb-2 h-1.5 w-full rounded-full bg-bg-elevated overflow-hidden">
                          <View
                            className="h-full bg-accent-primary"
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
                        </View>
                      ) : null}

                      <View className="flex-row items-center justify-between">
                        <Text className="text-text-muted text-xs">
                          {download
                            ? `${download.progress_bytes}${
                                download.total_bytes
                                  ? ` / ${download.total_bytes}`
                                  : ""
                              }`
                            : "Not downloaded yet"}
                        </Text>
                        <View className="flex-row items-center gap-2">
                          {download ? (
                            <>
                              <TouchableOpacity
                                className="flex-row items-center px-2.5 py-1.5 rounded-lg border border-accent-info/30 bg-accent-info/10"
                                disabled={
                                  verifyDownloadMutation.isPending ||
                                  deleteDownloadMutation.isPending
                                }
                                onPress={() =>
                                  verifyDownloadMutation.mutate(
                                    download.download_id,
                                  )
                                }
                              >
                                <ShieldCheck size={12} color="#3B82F6" />
                                <Text className="text-accent-info text-[11px] uppercase font-bold ml-1">
                                  Verify
                                </Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                className={`flex-row items-center px-2.5 py-1.5 rounded-lg border bg-bg-elevated ${
                                  embeddedInTabs
                                    ? "border-border-subtle"
                                    : "border-border-default"
                                }`}
                                disabled={
                                  verifyDownloadMutation.isPending ||
                                  deleteDownloadMutation.isPending
                                }
                                onPress={() =>
                                  deleteDownloadMutation.mutate(
                                    download.download_id,
                                  )
                                }
                              >
                                <Trash2 size={12} color="#B8B8B8" />
                                <Text className="text-text-secondary text-[11px] uppercase font-bold ml-1">
                                  Remove
                                </Text>
                              </TouchableOpacity>
                            </>
                          ) : null}
                          {canDownload ? (
                            <TouchableOpacity
                              className="flex-row items-center px-2.5 py-1.5 rounded-lg border border-accent-primary/30 bg-accent-primary/10"
                              disabled={isDownloadBusy}
                              onPress={() =>
                                void startDownload(item.item_db_id)
                              }
                            >
                              <Download size={12} color="#1b1f24" />
                              <Text className="text-accent-primary text-[11px] uppercase font-bold ml-1">
                                {isDownloadBusy
                                  ? "Downloading"
                                  : download?.status === "completed"
                                    ? "Re-download"
                                    : "Download"}
                              </Text>
                            </TouchableOpacity>
                          ) : null}
                        </View>
                      </View>
                    </View>
                  );
                })}

                {!shelfQuery.isLoading && shelfItems.length === 0 ? (
                  <View
                    className={`bg-bg-surface border border-dashed rounded-2xl p-4 ${
                      embeddedInTabs
                        ? "border-border-subtle"
                        : "border-border-default"
                    }`}
                  >
                    <Text className="text-text-muted">
                      No items in this source shelf yet.
                    </Text>
                  </View>
                ) : null}
              </ScrollView>
            </>
          ) : (
            <View className="flex-1 items-center justify-center px-6">
              <Text className="text-text-primary text-lg font-semibold mb-2">
                No subscribed sources
              </Text>
              <Text className="text-text-muted text-center mb-4">
                Subscribe from Discover, then open your content from Library.
              </Text>
              <TouchableOpacity
                className="px-4 py-2 rounded-lg bg-accent-primary/15 border border-accent-primary/30"
                onPress={() => setActiveTab("discover")}
              >
                <Text className="text-accent-primary font-bold uppercase text-xs">
                  Go to Discover
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}
    </SafeAreaView>
  );
}

export default function SourcesRoute() {
  return <SourcesScreen />;
}
