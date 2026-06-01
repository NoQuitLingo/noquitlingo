import { ActivityIndicator, Text, TextInput, TouchableOpacity, View } from "react-native";
import { ChevronLeft, Search, X } from "lucide-react-native";

import {
  DISCOVER_FILTERS,
  type DiscoverSourceFilter,
  type SourceTab,
} from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";
import { colorTokens } from "../../../styles/tokens";

export function LoadingSourcesCard() {
  return (
    <View
      style={styles.foregroundLayer}
      className="items-center justify-center px-4"
    >
      <View style={styles.glassCard} className="w-full px-6 py-8 items-center">
        <ActivityIndicator size="large" color={colorTokens.text.primary} />
        <Text className="mt-4 text-text-primary text-base font-semibold">
          Loading sources...
        </Text>
        <Text className="mt-1 text-center text-sm text-text-muted">
          Syncing subscriptions, downloads, and discover results.
        </Text>
      </View>
    </View>
  );
}

export function SourcesBackButton({ onPress }: { onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      className="self-start mb-4 rounded-full border px-3 py-2 flex-row items-center"
      style={styles.neutralBorderSurface}
    >
      <ChevronLeft color={colorTokens.text.secondary} size={16} />
      <Text className="ml-1.5 text-text-secondary text-xs font-semibold uppercase tracking-wide">
        Back
      </Text>
    </TouchableOpacity>
  );
}

export function SourcesPageTitle({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <View className="mb-5">
      <Text className="text-4xl font-serif font-bold tracking-tight text-text-primary">
        {title}
      </Text>
      <Text className="mt-2 text-sm leading-6 text-text-muted">
        {description}
      </Text>
    </View>
  );
}

export function SourcesTabRail({
  activeTab,
  onChange,
}: {
  activeTab: SourceTab;
  onChange: (tab: SourceTab) => void;
}) {
  return (
    <View style={styles.tabRail} className="mb-4 flex-row">
      {(
        [
          ["library", "Library"],
          ["discover", "Discover"],
        ] as const
      ).map(([tabId, label]) => {
        const active = activeTab === tabId;
        return (
          <TouchableOpacity
            key={`sources-mobile-tab-${tabId}`}
            className="flex-1 px-3 py-2.5 items-center"
            style={active ? styles.tabPillActive : styles.tabPillInactive}
            onPress={() => onChange(tabId)}
          >
            <Text
              className={`text-xs font-semibold ${
                active ? "text-text-inverse" : "text-text-muted"
              }`}
            >
              {label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export function SourcesMessageBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <View style={styles.infoBanner} className="mb-4 px-4 py-3">
      <Text className="text-sm leading-6 text-text-muted">{message}</Text>
    </View>
  );
}

export function DiscoverControls({
  discoverInput,
  discoverQuery,
  discoverSourceTypeFilter,
  discoverCountByType,
  visibleCount,
  subscribedCount,
  setDiscoverInput,
  setDiscoverQuery,
  setDiscoverSourceTypeFilter,
}: {
  discoverInput: string;
  discoverQuery: string;
  discoverSourceTypeFilter: DiscoverSourceFilter;
  discoverCountByType: Record<DiscoverSourceFilter, number>;
  visibleCount: number;
  subscribedCount: number;
  setDiscoverInput: (value: string) => void;
  setDiscoverQuery: (value: string) => void;
  setDiscoverSourceTypeFilter: (value: DiscoverSourceFilter) => void;
}) {
  return (
    <View style={styles.glassCard} className="mb-4 p-4">
      <View className="flex-row gap-2">
        <View
          className="flex-1 px-3 h-11 flex-row items-center"
          style={styles.searchInputShell}
        >
          <Search size={16} color={colorTokens.text.muted} />
          <TextInput
            className="flex-1 ml-2 text-text-primary h-10"
            placeholder="Search source providers..."
            placeholderTextColor={colorTokens.text.muted}
            value={discoverInput}
            onChangeText={setDiscoverInput}
            onSubmitEditing={() => setDiscoverQuery(discoverInput.trim())}
            returnKeyType="search"
          />
          {discoverInput || discoverQuery ? (
            <TouchableOpacity
              className="rounded-full p-1"
              onPress={() => {
                setDiscoverInput("");
                setDiscoverQuery("");
              }}
            >
              <X size={14} color={colorTokens.text.muted} />
            </TouchableOpacity>
          ) : null}
        </View>
        <TouchableOpacity
          className="rounded-xl px-4 items-center justify-center"
          style={styles.tabPillActive}
          onPress={() => setDiscoverQuery(discoverInput.trim())}
        >
          <Text className="text-text-inverse text-xs font-semibold">Search</Text>
        </TouchableOpacity>
      </View>

      <View className="mt-3 flex-row flex-wrap items-center gap-2">
        <View style={styles.statsPill}>
          <Text className="text-[11px] font-semibold text-text-secondary">
            {visibleCount} visible
          </Text>
        </View>
        <View style={styles.statsPill}>
          <Text className="text-[11px] font-semibold text-text-secondary">
            {subscribedCount} subscribed
          </Text>
        </View>
        {discoverQuery ? (
          <View style={styles.queryPill}>
            <Text className="text-[11px] font-semibold text-text-secondary">
              Query: {discoverQuery}
            </Text>
          </View>
        ) : null}
      </View>

      <View className="mt-3 flex-row flex-wrap gap-2">
        {DISCOVER_FILTERS.map((filter) => {
          const active = discoverSourceTypeFilter === filter.id;
          return (
            <TouchableOpacity
              key={filter.id}
              className="px-3 py-1.5 rounded-full border"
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
                {filter.label} ({discoverCountByType[filter.id]})
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

export function EmptySourcesPrompt({ onOpenDiscover }: { onOpenDiscover: () => void }) {
  return (
    <View style={styles.emptyCard} className="px-5 py-6">
      <Text className="text-lg font-semibold text-text-primary">
        No subscribed sources
      </Text>
      <Text className="mt-2 text-sm leading-6 text-text-muted">
        Library only shows subscribed sources and their item list.
      </Text>
      <TouchableOpacity
        className="self-start mt-4 rounded-full border px-4 py-2"
        style={styles.emptyPrimaryButton}
        onPress={onOpenDiscover}
      >
        <Text className="text-xs font-semibold uppercase text-text-secondary">
          Go to Discover
        </Text>
      </TouchableOpacity>
    </View>
  );
}
