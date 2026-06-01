import { Text, TouchableOpacity, View } from "react-native";
import { type SourceSubscriptionItem } from "@lumoralingo/api";
import { ChevronDown, RefreshCw } from "lucide-react-native";
import { colorTokens } from "../../../styles/tokens";
import {
  formatSourceTypeLabel,
  getSubscriptionLabel,
} from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";

type SourceSelectorCardProps = {
  activeSub: SourceSubscriptionItem | null;
  activeSubId: number | null;
  activeSourceSummary: string;
  isMenuOpen: boolean;
  isPodcastSourceActive: boolean;
  isRefreshPending: boolean;
  subscriptions: SourceSubscriptionItem[];
  onRefresh: (subscriptionId: number) => void;
  onSelectSubscription: (subscriptionId: number) => void;
  onToggleMenu: () => void;
};

export function SourceSelectorCard({
  activeSub,
  activeSubId,
  activeSourceSummary,
  isMenuOpen,
  isPodcastSourceActive,
  isRefreshPending,
  subscriptions,
  onRefresh,
  onSelectSubscription,
  onToggleMenu,
}: SourceSelectorCardProps) {
  const refreshDisabled = activeSubId === null || isRefreshPending;

  return (
    <View style={styles.elevatedGlassCard} className="mb-5 p-4">
      <Text className="mb-2 text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
        Active Source
      </Text>

      <TouchableOpacity
        className="w-full px-3 py-3"
        style={styles.selectorButton}
        onPress={onToggleMenu}
      >
        <View className="pr-6">
          <Text
            className="text-sm font-semibold text-text-primary"
            numberOfLines={1}
          >
            {activeSub?.title ?? "Select source"}
          </Text>
          <Text className="mt-0.5 text-xs text-text-muted" numberOfLines={1}>
            {activeSourceSummary}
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
          {subscriptions.map((sub) => {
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
                onPress={() => onSelectSubscription(sub.subscription_id)}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text
                    className="flex-1 text-sm font-semibold text-text-primary"
                    numberOfLines={1}
                  >
                    {getSubscriptionLabel(sub)}
                  </Text>
                  <View
                    style={[styles.subtleBadge, styles.discoverSourceBadge]}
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
          disabled={refreshDisabled}
          className="self-start mt-3 flex-row items-center rounded-full px-5"
          style={[
            styles.refreshButton,
            styles.libraryRefreshButton,
            refreshDisabled ? styles.primaryButtonDisabled : undefined,
          ]}
          onPress={() => {
            if (activeSubId !== null) {
              onRefresh(activeSubId);
            }
          }}
        >
          <RefreshCw size={14} color={colorTokens.text.inverse} />
          <Text className="ml-2 text-sm font-semibold text-text-inverse">
            Refresh Shelf
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}
