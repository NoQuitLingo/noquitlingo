import { Text, TouchableOpacity, View } from "react-native";
import { ArrowRight } from "lucide-react-native";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";

interface ReadingBenchmarkEntryCardProps {
  onPress: () => void;
}

export function ReadingBenchmarkEntryCard({
  onPress,
}: ReadingBenchmarkEntryCardProps) {
  const { colors, nativeWindFallbacks } = useMobileTheme();
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel="Open Reading Benchmark"
      activeOpacity={0.76}
      className="mb-5 rounded-2xl border border-border-default bg-surface-card px-4 py-4"
      style={nativeWindFallbacks.borderDefault}
      onPress={onPress}
    >
      <View className="flex-row items-center justify-between">
        <View className="flex-1 pr-3">
          <Text className="text-text-primary text-sm font-bold">
            Reading Benchmark
          </Text>
          <Text className="mt-1 text-text-muted text-xs leading-5">
            Replays the HAR fixture for EPUB text, lookup history, and
            collocations without network requests.
          </Text>
        </View>
        <View className="rounded-full bg-surface-raised px-3 py-2 flex-row items-center">
          <Text className="text-text-secondary text-[10px] font-bold uppercase mr-1">
            Open Reading Benchmark
          </Text>
          <ArrowRight size={12} color={colors.text.secondary} />
        </View>
      </View>
    </TouchableOpacity>
  );
}
