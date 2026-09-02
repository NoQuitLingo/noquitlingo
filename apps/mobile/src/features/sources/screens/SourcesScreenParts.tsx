import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { ChevronLeft, RefreshCw } from "lucide-react-native";

import { styles } from "./SourcesScreen.styles";
import { useThemedStyles } from "../../../theme/mobileThemeContext";

import { useMobileTheme } from "../../../theme/mobileThemeContext";
export function LoadingSourcesCard() {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  return (
    <View
      style={themedStyles.foregroundLayer}
      className="items-center justify-center px-4"
    >
      <View
        style={themedStyles.glassCard}
        className="w-full px-6 py-8 items-center"
      >
        <ActivityIndicator size="large" color={colors.text.primary} />
        <Text className="mt-4 text-text-primary text-base font-semibold">
          Loading sources...
        </Text>
        <Text className="mt-1 text-center text-sm text-text-muted">
          Loading local books, comics, and audiobooks.
        </Text>
      </View>
    </View>
  );
}

export function SourcesBackButton({ onPress }: { onPress: () => void }) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="self-start mb-4 rounded-full border px-3 py-2 flex-row items-center"
      style={themedStyles.neutralBorderSurface}
    >
      <ChevronLeft color={colors.text.secondary} size={16} />
      <Text className="ml-1.5 text-text-secondary text-xs font-semibold uppercase tracking-wide">
        Back
      </Text>
    </Pressable>
  );
}

export function SourcesPageTitle({
  isRefreshPending,
  onRefresh,
}: {
  isRefreshPending: boolean;
  onRefresh: () => void;
}) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  return (
    <View className="mb-4 flex-row items-start justify-between gap-3">
      <View className="flex-1">
        <Text className="text-3xl font-serif font-bold text-text-primary">
          Local Library
        </Text>
        <Text className="mt-2 text-sm leading-5 text-text-muted">
          Browse local content.
        </Text>
      </View>
      <Pressable
        accessibilityLabel="Refresh shelf"
        accessibilityRole="button"
        disabled={isRefreshPending}
        onPress={onRefresh}
        style={[
          themedStyles.refreshIconButton,
          isRefreshPending ? themedStyles.disabledControl : undefined,
        ]}
      >
        <RefreshCw color={colors.text.inverse} size={18} />
      </Pressable>
    </View>
  );
}

export function SourcesMessageBanner({ message }: { message: string | null }) {
  const themedStyles = useThemedStyles(styles);
  if (!message) return null;
  return (
    <View style={themedStyles.infoBanner} className="mb-4 px-4 py-3">
      <Text className="text-sm leading-6 text-text-muted">{message}</Text>
    </View>
  );
}

export function EmptySourcesPrompt() {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.emptyCard} className="px-5 py-6">
      <Text className="text-lg font-semibold text-text-primary">
        No local library sources
      </Text>
      <Text className="mt-2 text-sm leading-6 text-text-muted">
        Add content under the configured local library folders, then refresh the
        shelf.
      </Text>
    </View>
  );
}
