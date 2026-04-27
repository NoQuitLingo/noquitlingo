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
import {
  ChevronLeft,
  Search,
  BookOpen,
  Link2,
  ChevronDown,
  Clock3,
  Brain,
} from "lucide-react-native";
import { nativeWindFallbacks } from "../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../src/styles/surfaces";

type ItemType = "all" | "word" | "phrase";
type SortType = "recent" | "count" | "difficulty";

interface WeakPointItem {
  text: string;
  item_type: "word" | "phrase";
  encounter_count: number;
  last_seen_at?: string | null;
  difficulty_score?: number | null;
  in_review_queue: boolean;
  source_types: string[];
  next_review_at?: string | null;
  review_repetition: number;
  sample_contexts: Array<{
    source_type: string;
    source_id?: string | null;
    context_sentence: string;
    seen_at: string;
  }>;
}

interface WeakPointResponse {
  items: WeakPointItem[];
  total: number;
  limit: number;
  offset: number;
}

const PAGE_SIZE = 20;

const getItemKey = (item: WeakPointItem) => `${item.item_type}:${item.text}`;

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
    <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-bg-surface"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft color="#1b1f24" size={24} />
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
          className="bg-bg-surface border border-border-default rounded-xl flex-row items-center px-3 mb-3"
          style={nativeWindFallbacks.borderDefault}
        >
          <Search size={16} color="#6b7280" />
          <TextInput
            className="flex-1 ml-2 text-text-primary h-10"
            placeholder="Search weak points..."
            placeholderTextColor="#6b7280"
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
                  ? "bg-accent-primary/10 border-accent-primary"
                  : "bg-bg-surface border-border-default"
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
                    ? "text-accent-primary"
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
                  ? "bg-accent-info/10 border-accent-info"
                  : "bg-bg-surface border-border-default"
              }`}
              style={
                sort === opt.key
                  ? nativeWindFallbacks.infoSelected
                  : nativeWindFallbacks.borderDefault
              }
            >
              <Text
                className={`text-[10px] font-bold uppercase ${
                  sort === opt.key ? "text-accent-info" : "text-text-muted"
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
          <ActivityIndicator size="large" color="#1b1f24" />
        </View>
      ) : error ? (
        <View className="flex-1 items-center justify-center px-6">
          <Text className="text-accent-danger text-center mb-3">
            Failed to load weak points.
          </Text>
          <TouchableOpacity
            onPress={() => refetch()}
            className="px-4 py-2 rounded-lg bg-bg-surface border border-border-default"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-sm">Retry</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={getItemKey}
          contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
          refreshing={isFetching}
          onRefresh={() => refetch()}
          ListEmptyComponent={
            <View className="items-center py-20">
              <BookOpen size={44} color="#555" />
              <Text className="text-text-muted mt-4">No weak points found</Text>
            </View>
          }
          ListFooterComponent={
            hasNextPage ? (
              <TouchableOpacity
                onPress={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                className="bg-bg-surface border border-border-default rounded-xl p-4 items-center mt-2"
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
            const itemKey = getItemKey(item);
            const isExpanded = expandedItems.has(itemKey);
            return (
              <TouchableOpacity
                activeOpacity={0.9}
                onPress={() => toggleItemExpanded(itemKey)}
                className="bg-bg-surface border border-border-default rounded-xl p-4 mb-3"
                style={nativeWindFallbacks.borderDefault}
              >
                <View className="flex-row items-center justify-between mb-2">
                  <View className="flex-row items-center gap-2">
                    <View
                      className={`px-2 py-0.5 rounded ${
                        item.item_type === "phrase"
                          ? "bg-accent-info/20"
                          : "bg-accent-primary/20"
                      }`}
                    >
                      <Text
                        className={`text-[10px] font-bold uppercase ${
                          item.item_type === "phrase"
                            ? "text-accent-info"
                            : "text-accent-primary"
                        }`}
                      >
                        {item.item_type}
                      </Text>
                    </View>
                    {item.in_review_queue && (
                      <View className="px-2 py-0.5 rounded bg-accent-warning/20">
                        <Text className="text-accent-warning text-[10px] font-bold uppercase">
                          In queue
                        </Text>
                      </View>
                    )}
                  </View>
                  <View className="items-end">
                    <Text className="text-text-muted text-[11px] font-mono">
                      {item.encounter_count}x
                    </Text>
                    <View className="flex-row items-center mt-1">
                      <Text className="text-text-muted text-[10px] mr-1">
                        Details
                      </Text>
                      <ChevronDown
                        size={12}
                        color="#6b7280"
                        style={{
                          transform: [
                            { rotate: isExpanded ? "180deg" : "0deg" },
                          ],
                        }}
                      />
                    </View>
                  </View>
                </View>

                <Text className="text-text-primary text-lg font-serif mb-1">
                  {item.text}
                </Text>

                <View className="flex-row items-center justify-between flex-wrap gap-2">
                  <Text className="text-text-muted text-xs flex-row items-center">
                    {item.last_seen_at
                      ? new Date(item.last_seen_at).toLocaleDateString()
                      : "No date"}
                  </Text>
                  {item.difficulty_score != null && (
                    <View className="flex-row items-center gap-1">
                      <Link2 size={12} color="#2563eb" />
                      <Text className="text-accent-info text-xs font-mono">
                        {item.difficulty_score.toFixed(2)}
                      </Text>
                    </View>
                  )}
                </View>

                {isExpanded ? (
                  <View
                    className="mt-3 border-t border-border-default pt-3"
                    style={nativeWindFallbacks.borderTopDefault}
                  >
                    <View className="flex-row flex-wrap gap-2 mb-3">
                      {item.source_types.map((source) => (
                        <View
                          key={`${itemKey}:${source}`}
                          className="rounded-full border border-border-default bg-bg-base px-2 py-1"
                          style={nativeWindFallbacks.borderDefault}
                        >
                          <Text className="text-text-secondary text-[10px] font-bold uppercase">
                            {source}
                          </Text>
                        </View>
                      ))}
                    </View>

                    <View className="flex-row flex-wrap gap-3 mb-3">
                      <View className="flex-row items-center">
                        <Brain size={12} color="#6b7280" />
                        <Text className="text-text-muted text-xs ml-1">
                          Repetition {item.review_repetition}
                        </Text>
                      </View>
                      {item.next_review_at ? (
                        <View className="flex-row items-center">
                          <Clock3 size={12} color="#6b7280" />
                          <Text className="text-text-muted text-xs ml-1">
                            Next{" "}
                            {new Date(item.next_review_at).toLocaleDateString()}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    {item.sample_contexts.length > 0 ? (
                      <View>
                        {item.sample_contexts.map((context, index) => {
                          const contextKey = `${itemKey}:ctx:${index}`;
                          const contextExpanded =
                            expandedContexts.has(contextKey);
                          const needsTruncation =
                            context.context_sentence.length > 180;
                          return (
                            <View
                              key={contextKey}
                              className="rounded-lg border border-border-default bg-bg-base p-3 mb-2"
                              style={nativeWindFallbacks.borderDefault}
                            >
                              <View className="flex-row items-center justify-between mb-2">
                                <Text className="text-text-muted text-[10px] font-bold uppercase">
                                  {context.source_type}
                                </Text>
                                <Text className="text-text-muted text-[10px]">
                                  {new Date(
                                    context.seen_at,
                                  ).toLocaleDateString()}
                                </Text>
                              </View>
                              {context.source_id ? (
                                <View className="flex-row items-center mb-2">
                                  <Link2 size={12} color="#6b7280" />
                                  <Text
                                    className="text-text-muted text-[11px] ml-1 flex-1"
                                    numberOfLines={1}
                                  >
                                    {context.source_id}
                                  </Text>
                                </View>
                              ) : null}
                              <Text className="text-text-secondary text-sm leading-6">
                                {!contextExpanded && needsTruncation
                                  ? `${context.context_sentence.slice(0, 180)}...`
                                  : context.context_sentence}
                              </Text>
                              {needsTruncation ? (
                                <TouchableOpacity
                                  className="mt-2 self-start"
                                  onPress={() =>
                                    toggleContextExpanded(contextKey)
                                  }
                                >
                                  <Text className="text-accent-primary text-xs font-semibold">
                                    {contextExpanded
                                      ? "Show less"
                                      : "Show more"}
                                  </Text>
                                </TouchableOpacity>
                              ) : null}
                            </View>
                          );
                        })}
                      </View>
                    ) : (
                      <Text className="text-text-muted text-xs">
                        No sample contexts available yet.
                      </Text>
                    )}
                  </View>
                ) : null}
              </TouchableOpacity>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}
