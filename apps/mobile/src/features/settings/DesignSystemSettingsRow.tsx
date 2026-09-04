import { Text, TouchableOpacity, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { mobileRoutes } from "../../navigation/routes";
import { shouldShowDesignSystemSettingsRow } from "./DesignSystemSettingsRowVisibility";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";

export { shouldShowDesignSystemSettingsRow };

export function DesignSystemSettingsRow({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  if (!shouldShowDesignSystemSettingsRow()) {
    return null;
  }

  return (
    <TouchableOpacity
      onPress={() => onNavigate(mobileRoutes.designSystem())}
      className="mt-2 flex-row items-center justify-between rounded-xl border bg-surface-raised p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-1 pe-3">
        <Text className="font-semibold text-text-primary">
          {t("settings:developer.designSystemTitle")}
        </Text>
        <Text className="mt-1 text-xs text-text-muted">
          {t("settings:developer.designSystemDescription")}
        </Text>
      </View>
      <ForwardChevronIcon size={18} color={colors.text.muted} />
    </TouchableOpacity>
  );
}
