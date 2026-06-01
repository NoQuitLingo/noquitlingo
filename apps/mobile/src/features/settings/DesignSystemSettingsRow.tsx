import { ChevronRight } from "lucide-react-native";
import { Text, TouchableOpacity, View } from "react-native";

import { mobileRoutes } from "../../navigation/routes";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens } from "../../styles/tokens";
import { shouldShowDesignSystemSettingsRow } from "./DesignSystemSettingsRowVisibility";

export { shouldShowDesignSystemSettingsRow };

export function DesignSystemSettingsRow({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  if (!shouldShowDesignSystemSettingsRow()) {
    return null;
  }

  return (
    <TouchableOpacity
      onPress={() => onNavigate(mobileRoutes.designSystem())}
      className="mt-2 flex-row items-center justify-between rounded-xl border bg-surface-raised p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-1 pr-3">
        <Text className="font-semibold text-text-primary">Design System</Text>
        <Text className="mt-1 text-xs text-text-muted">
          Open native Storybook inside this dev client.
        </Text>
      </View>
      <ChevronRight size={18} color={colorTokens.text.muted} />
    </TouchableOpacity>
  );
}
