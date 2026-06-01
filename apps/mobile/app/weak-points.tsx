import { useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  TextInput,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { apiGet } from "@lumoralingo/api";
import { ChevronLeft, Search } from "lucide-react-native";
import {
  getWeakPointItemKey,
  WeakPointItemCard,
  WeakPointsEmptyState,
  type WeakPointItem,
} from "../src/features/weak-points/WeakPointsCards";
import { nativeWindFallbacks } from "../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../src/styles/surfaces";
import { colorTokens } from "../src/styles/tokens";

type ItemType = "all" | "word" | "phrase";
type SortType = "recent" | "count" | "difficulty";

interface WeakPointResponse {
  items: WeakPointItem[];
  total: number;
  limit: number;
  offset: number;
}

const PAGE_SIZE = 20;

export default function WeakPointsRoute() {
  const router = useRouter();
  const [itemType, setItemType] = useState<ItemType>("all");
  const [sort, setSort] = useState<SortType>("recent");
  const [query, setQuery] = useState("");
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [expandedContexts, setExpandedContexts] = useState<Set<string>>(
    new Set(),
  );

  const buildRequestUrl = useMemo(() => {
    return (offset: number) => {
      const params = new URLSearchParams({
        item_type: itemType,
        sort,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      if (query.trim()) {
        params.set("q", query.trim());
      }
      return `/api/vocabulary/unfamiliar-items?${params.toString()}`;
    };
  }, [itemType, sort, query]);

  const {
    data,
    isLoading,
    error,
    refetch,
    isFetching,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ["weak-points", itemType, sort, query.trim()],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      apiGet(buildRequestUrl(pageParam)) as Promise<WeakPointResponse>,
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < lastPage.total ? loaded : undefined;
    },
  });

  const items = data?.pages.flatMap((page) => page.items) || [];
  const total = data?.pages[0]?.total || 0;

  useEffect(() => {
    setExpandedItems(new Set());
    setExpandedContexts(new Set());
  }, [itemType, sort, query]);

  const toggleItemExpanded = (key: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleContextExpanded = (key: string) => {
    setExpandedContexts((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft color={colorTokens.text.primary} size={24} />
        </TouchableOpacity>
        <Text className="text-text-primary font-bold ml-2 text-base">
          Weak Points
        </Text>
      </View>

      <View
        className="px-4 pt-4 pb-3 border-b border-border-default"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View
          className="bg-surface-card border border-border-default rounded-xl flex-row items-center px-3 mb-3"
          style={nativeWindFallbacks.borderDefault}
        >
          <Search size={16} color={colorTokens.text.muted} />
          <TextInput
            className="flex-1 ml-2 text-text-primary h-10"
            placeholder="Search weak points..."
            placeholderTextColor={colorTokens.text.muted}
            value={query}
            onChangeText={setQuery}
          />
        </View>

        <View className="flex-row gap-2 mb-2">
          {(["all", "word", "phrase"] as const).map((type) => (
            <TouchableOpacity
              key={type}
              onPress={() => setItemType(type)}
              className={`px-3 py-2 rounded-lg border ${
                itemType === type
                  ? "bg-action-primary-bg/10 border-action-primary-bg"
                  : "bg-surface-card border-border-default"
              }`}
              style={
                itemType === type
                  ? nativeWindFallbacks.primarySelected
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text
                className={`text-xs font-bold uppercase ${
                  itemType === type
                    ? "text-action-primary-bg"
                    : "text-text-secondary"
                }`}
              >
                {type}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <View className="flex-row gap-2">
          {(
            [
              { key: "recent", label: "Recent" },
              { key: "count", label: "Most Seen" },
              { key: "difficulty", label: "Difficulty" },
            ] as const
          ).map((opt) => (
            <TouchableOpacity
              key={opt.key}
              onPress={() => setSort(opt.key)}
              className={`px-3 py-1.5 rounded-full border ${
                sort === opt.key
                  ? "bg-action-info-bg/10 border-action-info-bg"
                  : "bg-surface-card border-border-default"
              }`}
              style={
                sort === opt.key
                  ? nativeWindFallbacks.infoSelected
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text
                className={`text-[10px] font-bold uppercase ${
                  sort === opt.key ? "text-action-info-bg" : "text-text-muted"
                }`}
              >
                {opt.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {isLoading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color={colorTokens.text.primary} />
        </View>
      ) : error ? (
        <View className="flex-1 items-center justify-center px-6">
          <Text className="text-action-destructive-bg text-center mb-3">
            Failed to load weak points.
          </Text>
          <TouchableOpacity
            onPress={() => refetch()}
            className="px-4 py-2 rounded-lg bg-surface-card border border-border-default"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-sm">Retry</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={getWeakPointItemKey}
          contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
          refreshing={isFetching}
          onRefresh={() => refetch()}
          ListEmptyComponent={<WeakPointsEmptyState />}
          ListFooterComponent={
            hasNextPage ? (
              <TouchableOpacity
                onPress={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                className="bg-surface-card border border-border-default rounded-xl p-4 items-center mt-2"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary text-sm font-semibold">
                  {isFetchingNextPage
                    ? "Loading more..."
                    : `Load More (${items.length} / ${total})`}
                </Text>
              </TouchableOpacity>
            ) : items.length > 0 ? (
              <Text className="text-text-muted text-center text-xs mt-2">
                Showing {items.length} items
              </Text>
            ) : null
          }
          renderItem={({ item }) => {
            const itemKey = getWeakPointItemKey(item);
            return (
              <WeakPointItemCard
                item={item}
                expanded={expandedItems.has(itemKey)}
                expandedContextKeys={expandedContexts}
                onToggleExpanded={toggleItemExpanded}
                onToggleContextExpanded={toggleContextExpanded}
              />
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}
