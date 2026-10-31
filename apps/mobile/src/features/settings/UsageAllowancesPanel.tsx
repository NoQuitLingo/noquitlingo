import { Pressable, Text, View } from "react-native";
import { useUsageAllowancePresentation } from "@lumoralingo/shared";

export function UsageAllowancesPanel() {
  const view = useUsageAllowancePresentation();
  if (!view.visible) return null;
  return (
    <View className="mb-6 rounded-xl bg-surface-card p-4 gap-3">
      <View className="flex-row items-center justify-between gap-4">
        <Text
          accessibilityRole="header"
          className="font-semibold text-text-primary"
        >
          {view.title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={view.refreshLabel}
          onPress={view.refresh}
          className="p-3"
        >
          <Text className="text-text-primary">{view.refreshLabel}</Text>
        </Pressable>
      </View>
      {view.message ? (
        <Text
          accessibilityLiveRegion="polite"
          className="text-sm text-text-secondary"
        >
          {view.message}
        </Text>
      ) : null}
      {view.pending ? (
        <Text className="text-sm text-text-secondary">{view.pending}</Text>
      ) : null}
      {view.concurrency ? (
        <Text className="text-sm text-text-secondary">{view.concurrency}</Text>
      ) : null}
      {view.rows.map((row) => (
        <View key={row.id} className="gap-1">
          <Text className="font-medium text-text-primary">{row.title}</Text>
          {row.unavailable ? (
            <Text className="text-sm text-text-secondary">
              {row.unavailable}
            </Text>
          ) : null}
          {row.windows.map((window) => (
            <View key={window.period} className="py-1">
              <Text className="text-sm text-text-secondary">
                {window.summary}
              </Text>
              <Text className="text-sm text-text-secondary">
                {window.consumption}
              </Text>
              <Text className="text-sm text-text-secondary">
                {window.reset}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}
