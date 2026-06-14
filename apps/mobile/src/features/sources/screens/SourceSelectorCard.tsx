import { Text, TouchableOpacity, View } from "react-native";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import { ChevronDown, RefreshCw } from "lucide-react-native";

import { colorTokens } from "../../../styles/tokens";
import { formatSourceTypeLabel } from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";

type SourceSelectorCardProps = {
  activeSource: LocalSourceLibrarySource | null;
  isMenuOpen: boolean;
  isRefreshPending: boolean;
  sources: LocalSourceLibrarySource[];
  onRefresh: () => void;
  onSelectSource: (sourceId: string) => void;
  onToggleMenu: () => void;
};

export function SourceSelectorCard({
  activeSource,
  isMenuOpen,
  isRefreshPending,
  sources,
  onRefresh,
  onSelectSource,
  onToggleMenu,
}: SourceSelectorCardProps) {
  return (
    <View style={styles.elevatedGlassCard} className="mb-5 p-4">
      <Text className="mb-2 text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
        Active Source
      </Text>

      <TouchableOpacity
        accessibilityLabel="Select active source"
        className="w-full px-3 py-3"
        style={styles.selectorButton}
        onPress={onToggleMenu}
      >
        <View className="pr-6">
          <Text
            className="text-sm font-semibold text-text-primary"
            numberOfLines={1}
          >
            {activeSource?.title ?? "Select source"}
          </Text>
          <Text className="mt-0.5 text-xs text-text-muted" numberOfLines={1}>
            {activeSource?.summary ||
              (activeSource
                ? formatSourceTypeLabel(activeSource.source_type)
                : "No source selected")}
          </Text>
        </View>
        <ChevronDown
          size={16}
          color={colorTokens.text.muted}
          style={{
            position: "absolute",
            right: 12,
            top: "50%",
            transform: [
              { translateY: -8 },
              { rotate: isMenuOpen ? "180deg" : "0deg" },
            ],
          }}
        />
      </TouchableOpacity>

      {isMenuOpen ? (
        <View style={styles.selectorMenu} className="mt-2 p-1.5">
          {sources.map((source) => {
            const active = source.source_id === activeSource?.source_id;
            return (
              <TouchableOpacity
                key={source.source_id}
                className="mb-1 rounded-xl border px-3 py-2 last:mb-0"
                style={
                  active
                    ? styles.selectorMenuItemActive
                    : styles.selectorMenuItemInactive
                }
                onPress={() => onSelectSource(source.source_id)}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text
                    className="flex-1 text-sm font-semibold text-text-primary"
                    numberOfLines={1}
                  >
                    {source.title}
                  </Text>
                  <View style={[styles.subtleBadge, styles.sourceTypeBadge]}>
                    <Text className="text-[10px] uppercase text-text-muted">
                      {formatSourceTypeLabel(source.source_type)}
                    </Text>
                  </View>
                </View>
                {source.summary ? (
                  <Text
                    className="mt-1 text-xs text-text-muted"
                    numberOfLines={1}
                  >
                    {source.summary}
                  </Text>
                ) : null}
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

      <TouchableOpacity
        disabled={isRefreshPending}
        className="self-start mt-3 flex-row items-center rounded-full px-5"
        style={[styles.primaryButton, isRefreshPending ? { opacity: 0.5 } : undefined]}
        onPress={onRefresh}
      >
        <RefreshCw size={14} color={colorTokens.text.inverse} />
        <Text className="ml-2 text-sm font-semibold text-text-inverse">
          Refresh Shelf
        </Text>
      </TouchableOpacity>
    </View>
  );
}
