import { useQuery } from "@tanstack/react-query";
import { reviewApi } from "@lumoralingo/api";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
} from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";

export default function MemoryCurveDebugScreen() {
  const router = useRouter();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["performance", "debug", "memory-curve"],
    queryFn: () => reviewApi.getDebugMemoryCurve(),
  });

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <View
        className="h-14 flex-row items-center px-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity onPress={() => router.back()} className="p-2 -ml-2">
          <ChevronLeft color={colorTokens.text.secondary} size={24} />
        </TouchableOpacity>
        <Text className="text-text-primary font-bold ml-2">
          Memory Curve Debug
        </Text>
      </View>

      {isLoading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color={colorTokens.text.primary} />
        </View>
      ) : error ? (
        <View className="flex-1 items-center justify-center px-6">
          <Text className="text-action-destructive-bg mb-3">
            Failed to load memory debug.
          </Text>
          <TouchableOpacity
            onPress={() => refetch()}
            className="px-4 py-2 rounded-lg bg-surface-card border border-border-default"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary">Retry</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <ScrollView className="flex-1 p-4">
          <Text className="text-text-muted text-xs uppercase mb-2">
            Raw Output
          </Text>
          <View
            className="bg-surface-card border border-border-default rounded-xl p-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-secondary text-xs font-mono leading-5">
              {JSON.stringify(data, null, 2)}
            </Text>
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
