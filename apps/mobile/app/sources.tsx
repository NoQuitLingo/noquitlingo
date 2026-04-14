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
  type SourceShelfItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronDown,
  Download,
  Trash2,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react-native";
import { mapBackendRouteToMobile } from "../src/utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../src/utils/analyticsTracker";

type SourceTab = "discover" | "library";
type DiscoverSourceFilter = "all" | "reading" | "podcast" | "audiobook";

type PodcastSourceDetail = {
  rss_url?: string;
  website_url?: string;
  author?: string;
  category?: string;
};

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

const getPreferredDownloadMode = (
  item: SourceDownloadItem | SourceShelfItem,
  sourceType?: string,
) => {
  const capabilities =
    "mode_capabilities" in item ? item.mode_capabilities : {};
  const capabilityEntries = Object.entries(capabilities ?? {});
  const supportedModes = capabilityEntries
    .filter(([, capability]) => capability !== "unsupported")
    .map(([mode]) => mode);

  if (sourceType === "podcast") {
    return supportedModes.includes("podcast_normal")
      ? "podcast_normal"
      : supportedModes.includes("podcast_intensive")
        ? "podcast_intensive"
        : undefined;
  }

  if (sourceType === "audiobook") {
    return supportedModes.includes("audiobook_casual")
      ? "audiobook_casual"
      : supportedModes.includes("audiobook_timeline")
        ? "audiobook_timeline"
        : undefined;
  }

  return undefined;
};

const getBookTone = (seed: string) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tones = [
    { cover: "#8B5E34", spine: "#5A3D22", text: "#F7F3EB" },
    { cover: "#3A678D", spine: "#274660", text: "#F2F7FC" },
    { cover: "#2E7468", spine: "#1E4D44", text: "#EEF8F6" },
    { cover: "#7B4C8A", spine: "#54335E", text: "#F6F0FA" },
    { cover: "#6D4E3D", spine: "#473227", text: "#F9F2EB" },
  ];
  return tones[n % tones.length];
};

const getBookMonogram = (title: string) => {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "BK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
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
  primaryButtonDisabled: {
    opacity: 0.5,
  },
  discoverSourceCard: {
    borderColor: "#dde1e7",
    backgroundColor: "#ffffff",
  },
  discoverSourceBadge: {
    borderColor: "#dde1e7",
    backgroundColor: "#f9fafb",
  },
  neutralBorderButton: {
    borderColor: "#dde1e7",
  },
  neutralBorderSurface: {
    borderColor: "#dde1e7",
    backgroundColor: "#ffffff",
  },
  discoverFilterActive: {
    borderColor: "#1c1c1e",
    backgroundColor: "#1c1c1e",
  },
  discoverFilterInactive: {
    borderColor: "#dde1e7",
    backgroundColor: "#f9fafb",
  },
  libraryItemShell: {
    backgroundColor: "rgba(249, 250, 251, 0.97)",
    borderColor: "#e8ebf0",
    shadowColor: "#1b1f24",
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
    elevation: 3,
  },
  discoverTabActive: {
    backgroundColor: "rgba(28, 28, 30, 0.1)",
    borderColor: "#1c1c1e",
  },
  libraryTabActive: {
    backgroundColor: "rgba(79, 70, 229, 0.1)",
    borderColor: "#4f46e5",
  },
  subtlePrimaryChip: {
    borderColor: "rgba(28, 28, 30, 0.2)",
    backgroundColor: "rgba(28, 28, 30, 0.1)",
  },
  subtleWarningChip: {
    borderColor: "rgba(178, 106, 0, 0.5)",
    backgroundColor: "rgba(178, 106, 0, 0.12)",
  },
  subtleWarningText: {
    color: "#b26a00",
  },
  subtleMutedText: {
    color: "#6b7280",
  },
  primaryGhostButton: {
    borderColor: "rgba(28, 28, 30, 0.5)",
    backgroundColor: "rgba(28, 28, 30, 0.1)",
  },
  primarySolidBorder: {
    borderColor: "rgba(28, 28, 30, 0.4)",
  },
  discoverEmptyButton: {
    borderColor: "rgba(28, 28, 30, 0.3)",
    backgroundColor: "rgba(28, 28, 30, 0.15)",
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
  const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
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

  useEffect(() => {
    setIsSourceMenuOpen(false);
  }, [activeSubId, activeTab]);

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
      subscriptions.find((item) => item.subscription_id === activeSubId) ??
      null,
    [activeSubId, subscriptions],
  );
  const isPodcastSourceActive = activeSub?.source_type === "podcast";

  const activePodcastDetailQuery = useQuery({
    queryKey: ["mobile-sources", "podcast-detail", activeSub?.source_id],
    queryFn: async () => {
      const response = await sourcesApi.getDiscoverSourceDetail(
        activeSub?.source_id as string,
      );
      return (response?.source?.detail_json || {}) as PodcastSourceDetail;
    },
    enabled: activeSub?.source_type === "podcast" && !!activeSub?.source_id,
  });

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

  const startDownload = async (itemDbId: number, mode?: string) => {
    try {
      setStartingDownloadItemIds((prev) => {
        const next = new Set(prev);
        next.add(itemDbId);
        return next;
      });
      await sourcesApi.startDownload(itemDbId, mode);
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
                ? "bg-bg-elevated"
                : "bg-bg-elevated border-border-default"
            }`}
            style={
              activeTab === "discover" ? styles.discoverTabActive : undefined
            }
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
                ? "bg-bg-elevated"
                : "bg-bg-elevated border-border-default"
            }`}
            style={
              activeTab === "library" ? styles.libraryTabActive : undefined
            }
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
          contentContainerStyle={{ padding: 16, paddingBottom: 140 }}
        >
          <View
            className="bg-bg-surface rounded-2xl border border-border-default p-4"
            style={embeddedInTabs ? styles.embeddedCardShell : undefined}
          >
            <View className="flex-row gap-2 mb-4">
              <View
                className="flex-1 bg-bg-elevated rounded-xl border border-border-default px-3 flex-row items-center"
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
              </View>
              <TouchableOpacity
                className="rounded-xl bg-accent-primary px-3 py-2.5 justify-center"
                onPress={() => setDiscoverQuery(discoverInput.trim())}
              >
                <Text className="text-text-inverse text-xs font-semibold">
                  Search
                </Text>
              </TouchableOpacity>
            </View>

            <Text className="text-text-muted text-sm mb-3">
              Discover handles subscribe/unsubscribe for each source.
            </Text>

            <View className="flex-row flex-wrap gap-2 mb-4">
              {DISCOVER_FILTERS.map((filter) => {
                const active = discoverSourceTypeFilter === filter.id;
                return (
                  <TouchableOpacity
                    key={filter.id}
                    className="px-3 py-1 rounded-full border"
                    style={
                      active
                        ? styles.discoverFilterActive
                        : styles.discoverFilterInactive
                    }
                    onPress={() => setDiscoverSourceTypeFilter(filter.id)}
                  >
                    <Text
                      className={`text-[11px] font-semibold ${
                        active ? "text-text-inverse" : "text-text-secondary"
                      }`}
                    >
                      {filter.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {filteredDiscoverItems.map((item: SourceDiscoverItem) => {
              const subscribed = subscribedSourceIds.has(item.source_id);
              const linkedSubscription = subscriptionsBySourceId.get(
                item.source_id,
              );
              const subscribeDisabled =
                subscribed || subscribeMutation.isPending;
              return (
                <View
                  key={item.source_id}
                  className="rounded-xl border border-border-default bg-bg-elevated p-4 mb-3"
                  style={styles.discoverSourceCard}
                >
                  <View className="flex-row items-start justify-between gap-2">
                    <Text className="text-text-primary font-semibold flex-1">
                      {item.title}
                    </Text>
                    <View
                      className="rounded-full border bg-bg-surface px-2 py-0.5"
                      style={styles.discoverSourceBadge}
                    >
                      <Text className="text-text-muted text-[10px] font-semibold uppercase tracking-wide">
                        {item.source_type}
                      </Text>
                    </View>
                  </View>

                  {item.summary ? (
                    <Text className="mt-1 text-sm text-text-muted">
                      {item.summary}
                    </Text>
                  ) : null}

                  <View className="mt-2 flex-row flex-wrap items-center gap-2">
                    {(item.supports || []).slice(0, 4).map((mode) => (
                      <View
                        key={`${item.source_id}-${mode}`}
                        className="rounded-full border px-2 py-0.5"
                        style={styles.subtlePrimaryChip}
                      >
                        <Text className="text-accent-primary text-[10px] font-semibold uppercase tracking-wide">
                          {mode}
                        </Text>
                      </View>
                    ))}
                  </View>

                  <Text
                    className="mt-2 text-[11px] text-text-muted"
                    numberOfLines={1}
                  >
                    source_id: {item.source_id}
                  </Text>

                  <View className="mt-3 flex-row items-center gap-2">
                    <TouchableOpacity
                      disabled={subscribeDisabled}
                      className="rounded-full bg-accent-primary px-3 py-1.5"
                      style={
                        subscribeDisabled
                          ? styles.primaryButtonDisabled
                          : undefined
                      }
                      onPress={() => subscribeMutation.mutate(item.source_id)}
                    >
                      <Text className="text-text-inverse text-xs font-semibold">
                        {subscribed ? "Subscribed" : "Subscribe"}
                      </Text>
                    </TouchableOpacity>

                    {linkedSubscription ? (
                      <TouchableOpacity
                        disabled={unsubscribeMutation.isPending}
                        className="rounded-full border px-3 py-1.5"
                        style={styles.neutralBorderButton}
                        onPress={() =>
                          unsubscribeMutation.mutate(
                            linkedSubscription.subscription_id,
                          )
                        }
                      >
                        <Text className="text-text-secondary text-xs font-semibold">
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
                className={`rounded-xl border border-dashed p-4 ${
                  embeddedInTabs
                    ? "border-border-subtle"
                    : "border-border-default"
                }`}
              >
                <Text className="text-text-muted">
                  No sources in this category.
                </Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      ) : (
        <View className="flex-1">
          {subscriptions.length > 0 ? (
            <ScrollView
              className="flex-1"
              contentContainerStyle={{ padding: 16, paddingBottom: 140 }}
            >
              <View
                className="bg-bg-surface rounded-2xl border border-border-default p-4 mb-4"
                style={embeddedInTabs ? styles.embeddedCardShell : undefined}
              >
                <Text className="text-text-muted text-[11px] font-bold uppercase tracking-wide mb-2">
                  Active Source
                </Text>
                <TouchableOpacity
                  className="w-full rounded-xl border border-border-default bg-bg-elevated px-3 py-3"
                  style={styles.neutralBorderSurface}
                  onPress={() => setIsSourceMenuOpen((prev) => !prev)}
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="flex-1">
                      <Text
                        className="text-text-primary text-sm font-semibold"
                        numberOfLines={1}
                      >
                        {activeSub?.title ?? "Select source"}
                      </Text>
                      <Text
                        className="text-text-muted text-xs mt-0.5"
                        numberOfLines={1}
                      >
                        {activeSub?.summary ||
                          activeSub?.source_type ||
                          "No source selected"}
                      </Text>
                    </View>
                    <ChevronDown
                      size={16}
                      color="#6b7280"
                      style={{
                        transform: [
                          { rotate: isSourceMenuOpen ? "180deg" : "0deg" },
                        ],
                      }}
                    />
                  </View>
                </TouchableOpacity>

                {isSourceMenuOpen ? (
                  <View
                    className="mt-2 rounded-xl border bg-bg-surface p-1.5"
                    style={styles.neutralBorderSurface}
                  >
                    {subscriptions.map((sub) => {
                      const active = sub.subscription_id === activeSubId;
                      return (
                        <TouchableOpacity
                          key={sub.subscription_id}
                          className={`mb-1 rounded-lg border px-3 py-2 last:mb-0 ${
                            active ? "" : "border-transparent bg-bg-surface"
                          }`}
                          style={active ? styles.subtlePrimaryChip : undefined}
                          onPress={() => {
                            setActiveSubId(sub.subscription_id);
                            setIsSourceMenuOpen(false);
                          }}
                        >
                          <View className="flex-row items-center justify-between gap-2">
                            <Text
                              className="text-text-primary text-sm font-semibold flex-1"
                              numberOfLines={1}
                            >
                              {getSubscriptionLabel(sub)}
                            </Text>
                            <Text className="text-text-muted text-[10px] uppercase">
                              {sub.source_type}
                            </Text>
                          </View>
                          {sub.summary ? (
                            <Text
                              className="text-text-muted text-xs mt-0.5"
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
                    className="self-start mt-3 flex-row items-center px-3 py-2 rounded-full bg-accent-primary border"
                    style={styles.primarySolidBorder}
                    onPress={() => {
                      if (activeSubId !== null) {
                        refreshShelfMutation.mutate(activeSubId);
                      }
                    }}
                  >
                    <RefreshCw size={14} color="#ffffff" />
                    <Text className="text-text-inverse text-xs font-semibold ml-2">
                      Refresh Shelf
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {isPodcastSourceActive ? (
                <View
                  className="bg-bg-surface rounded-2xl border border-border-default p-4 mb-4"
                  style={embeddedInTabs ? styles.libraryItemShell : undefined}
                >
                  <Text className="text-text-muted text-[11px] font-bold uppercase tracking-wide mb-2">
                    Podcast Source Actions
                  </Text>
                  <Text className="text-text-primary text-base font-semibold">
                    {activeSub?.title}
                  </Text>
                  {activeSub?.summary ? (
                    <Text className="text-text-muted text-sm mt-1">
                      {activeSub.summary}
                    </Text>
                  ) : null}
                  <View className="mt-3 flex-row flex-wrap gap-2">
                    {activePodcastDetailQuery.data?.author ? (
                      <View
                        className="rounded-full border px-2 py-0.5"
                        style={styles.subtlePrimaryChip}
                      >
                        <Text className="text-accent-primary text-[10px] font-semibold uppercase tracking-wide">
                          {activePodcastDetailQuery.data.author}
                        </Text>
                      </View>
                    ) : null}
                    {activePodcastDetailQuery.data?.category ? (
                      <View
                        className="rounded-full border px-2 py-0.5"
                        style={styles.subtlePrimaryChip}
                      >
                        <Text className="text-accent-primary text-[10px] font-semibold uppercase tracking-wide">
                          {activePodcastDetailQuery.data.category}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <View className="mt-4 flex-row flex-wrap gap-2">
                    {activePodcastDetailQuery.data?.rss_url ? (
                      <TouchableOpacity
                        className="rounded-full bg-accent-primary px-3 py-2"
                        onPress={() => {
                          const previewPath = mapBackendRouteToMobile(
                            "/podcast/preview",
                            {
                              rss_url: activePodcastDetailQuery.data?.rss_url,
                            },
                          );
                          router.push(previewPath as never);
                        }}
                      >
                        <Text className="text-text-inverse text-xs font-semibold uppercase">
                          Open Channel Preview
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                    <TouchableOpacity
                      className="rounded-full border px-3 py-2"
                      style={styles.neutralBorderSurface}
                      onPress={() =>
                        router.push("/podcast?tab=library" as never)
                      }
                    >
                      <Text className="text-text-secondary text-xs font-semibold uppercase">
                        Open Podcast Library
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      className="rounded-full border px-3 py-2"
                      style={styles.neutralBorderSurface}
                      onPress={() => {
                        if (activeSubId !== null) {
                          unsubscribeMutation.mutate(activeSubId);
                        }
                      }}
                      disabled={
                        unsubscribeMutation.isPending || activeSubId === null
                      }
                    >
                      <Text className="text-text-secondary text-xs font-semibold uppercase">
                        Unsubscribe Source
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : null}

              {shelfItems.map((item) => {
                const entries = Object.entries(item.mode_capabilities ?? {});
                const tone = getBookTone(item.title);
                const download = downloadByItemId.get(item.item_db_id) ?? null;
                const isStarting = startingDownloadItemIds.has(item.item_db_id);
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
                const primaryStatus = isStarting
                  ? "starting download..."
                  : download
                    ? `${download.status} • ${download.progress_bytes}${
                        download.total_bytes ? ` / ${download.total_bytes}` : ""
                      }`
                    : "Not downloaded yet.";

                return (
                  <View
                    key={item.item_db_id}
                    className="bg-bg-surface rounded-2xl border border-border-default p-4 mb-4"
                    style={embeddedInTabs ? styles.libraryItemShell : undefined}
                  >
                    <View
                      className="h-28 w-20 rounded-md overflow-hidden border border-border-default mb-4"
                      style={{ backgroundColor: tone.cover }}
                    >
                      <View
                        style={{
                          position: "absolute",
                          left: 0,
                          top: 0,
                          bottom: 0,
                          width: 8,
                          backgroundColor: tone.spine,
                        }}
                      />
                      <View className="flex-1 justify-between py-2 pl-3 pr-2">
                        <Text
                          className="text-[9px] font-semibold uppercase tracking-wider"
                          style={{ color: tone.text }}
                        >
                          Book
                        </Text>
                        <Text
                          className="text-lg font-bold"
                          style={{ color: tone.text }}
                        >
                          {getBookMonogram(item.title)}
                        </Text>
                      </View>
                    </View>

                    <View className="flex-row items-start justify-between gap-2 mb-1">
                      <Text
                        className="text-text-primary text-base font-semibold flex-1"
                        numberOfLines={1}
                      >
                        {item.title}
                      </Text>
                      {download ? (
                        <Text
                          className={`text-[10px] font-semibold uppercase ${getDownloadTone(download.status)}`}
                        >
                          {download.status}
                        </Text>
                      ) : null}
                    </View>

                    {item.summary ? (
                      <Text
                        className="text-text-muted text-sm mb-2"
                        numberOfLines={2}
                      >
                        {item.summary}
                      </Text>
                    ) : null}

                    <View className="flex-row flex-wrap gap-2 mb-2">
                      {entries.map(([mode, capability]) => (
                        <TouchableOpacity
                          key={`${item.item_db_id}-${mode}`}
                          disabled={capability === "unsupported"}
                          className={`px-3 py-1 rounded-full border ${
                            capability === "unsupported"
                              ? "border-border-default bg-bg-surface"
                              : capability === "derivable"
                                ? ""
                                : ""
                          }`}
                          style={
                            capability === "unsupported"
                              ? undefined
                              : capability === "derivable"
                                ? styles.subtleWarningChip
                                : styles.subtlePrimaryChip
                          }
                          onPress={() => void openItem(item.item_db_id, mode)}
                        >
                          <Text
                            className="text-[11px] font-semibold uppercase"
                            style={
                              capability === "unsupported"
                                ? styles.subtleMutedText
                                : capability === "derivable"
                                  ? styles.subtleWarningText
                                  : undefined
                            }
                          >
                            {mode}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>

                    {download?.total_bytes && download.total_bytes > 0 ? (
                      <View className="mt-1 h-1.5 w-full rounded-full bg-bg-base overflow-hidden">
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

                    <Text className="text-text-muted text-xs mt-2">
                      {primaryStatus}
                    </Text>

                    {download?.last_error ? (
                      <Text className="text-accent-danger text-xs mt-1">
                        {download.last_error}
                      </Text>
                    ) : null}

                    <View className="mt-3 flex-row flex-wrap items-center gap-2">
                      {canDownload ? (
                        <TouchableOpacity
                          className="flex-row items-center px-3 py-1 rounded-full border"
                          style={styles.primaryGhostButton}
                          disabled={isDownloadBusy}
                          onPress={() =>
                            void startDownload(
                              item.item_db_id,
                              getPreferredDownloadMode(
                                item,
                                activeSub?.source_type,
                              ),
                            )
                          }
                        >
                          <Download size={12} color="#1b1f24" />
                          <Text className="text-accent-primary text-[11px] font-semibold ml-1">
                            {isDownloadBusy
                              ? "Downloading..."
                              : download?.status === "completed"
                                ? "Re-download"
                                : "Download"}
                          </Text>
                        </TouchableOpacity>
                      ) : null}

                      {download ? (
                        <>
                          {download.mode ? (
                            <View
                              className="flex-row items-center px-2.5 py-1 rounded-full border"
                              style={styles.neutralBorderSurface}
                            >
                              <Text className="text-text-secondary text-[11px] font-semibold uppercase">
                                {download.mode.replace(/_/g, " ")}
                              </Text>
                            </View>
                          ) : null}
                          <TouchableOpacity
                            className="flex-row items-center px-2.5 py-1 rounded-full border bg-bg-surface"
                            style={styles.neutralBorderSurface}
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
                            <ShieldCheck size={12} color="#6b7280" />
                            <Text className="text-text-secondary text-[11px] font-semibold ml-1">
                              Verify
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            className="flex-row items-center px-2.5 py-1 rounded-full border bg-bg-surface"
                            style={styles.neutralBorderSurface}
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
                            <Trash2 size={12} color="#6b7280" />
                            <Text className="text-text-secondary text-[11px] font-semibold ml-1">
                              Remove
                            </Text>
                          </TouchableOpacity>
                        </>
                      ) : null}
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
          ) : (
            <View className="flex-1 items-center justify-center px-6">
              <Text className="text-text-primary text-lg font-semibold mb-2">
                No subscribed sources
              </Text>
              <Text className="text-text-muted text-center mb-4">
                Subscribe from Discover, then open your content from Library.
              </Text>
              <TouchableOpacity
                className="px-4 py-2 rounded-lg border"
                style={styles.discoverEmptyButton}
                onPress={() => {
                  if (forcedTab) {
                    router.push("/(tabs)/discover");
                    return;
                  }
                  setActiveTab("discover");
                }}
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
