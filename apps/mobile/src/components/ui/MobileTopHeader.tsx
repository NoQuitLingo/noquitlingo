import { Text, TouchableOpacity, View } from "react-native";
import type { ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { BackChevronIcon } from "./DirectionalIcons";

interface MobileTopHeaderProps {
  title: string;
  onBack?: () => void;
  rightSlot?: ReactNode;
}

export function MobileTopHeader({
  title,
  onBack,
  rightSlot,
}: MobileTopHeaderProps) {
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();

  return (
    <View
      className="h-14 flex-row items-center px-4 border-b bg-surface-card"
      style={surfaces.headerBorder}
    >
      {onBack ? (
        <TouchableOpacity
          accessibilityLabel={t("common:actions.back")}
          accessibilityRole="button"
          onPress={onBack}
          className="p-2 -ms-2"
        >
          <BackChevronIcon color={colors.text.primary} size={24} />
        </TouchableOpacity>
      ) : (
        <View className="w-8" />
      )}
      <Text
        className="text-text-primary font-bold ms-2 text-sm flex-1"
        numberOfLines={1}
      >
        {title}
      </Text>
      {rightSlot ? rightSlot : <View className="w-8" />}
    </View>
  );
}
