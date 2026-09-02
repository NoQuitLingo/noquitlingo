import { Text, TouchableOpacity, View } from "react-native";
import type { ReactNode } from "react";
import { ChevronLeft } from "lucide-react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";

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
  const { colors, surfaces } = useMobileTheme();

  return (
    <View
      className="h-14 flex-row items-center px-4 border-b bg-surface-card"
      style={surfaces.headerBorder}
    >
      {onBack ? (
        <TouchableOpacity onPress={onBack} className="p-2 -ml-2">
          <ChevronLeft color={colors.text.primary} size={24} />
        </TouchableOpacity>
      ) : (
        <View className="w-8" />
      )}
      <Text
        className="text-text-primary font-bold ml-2 text-sm flex-1"
        numberOfLines={1}
      >
        {title}
      </Text>
      {rightSlot ? rightSlot : <View className="w-8" />}
    </View>
  );
}
