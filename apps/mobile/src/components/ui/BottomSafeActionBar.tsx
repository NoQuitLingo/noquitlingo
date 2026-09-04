import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMobileTheme } from "../../theme/mobileThemeContext";

type BottomSafeActionBarProps = {
  children: ReactNode;
  className?: string;
};

export function BottomSafeActionBar({
  children,
  className,
}: BottomSafeActionBarProps) {
  const insets = useSafeAreaInsets();
  const { surfaces } = useMobileTheme();

  return (
    <View
      className={`absolute left-0 right-0 bottom-0 border-t bg-surface-card px-4 pt-3 ${className || ""}`.trim()}
      style={[
        surfaces.headerBorder,
        { paddingBottom: Math.max(insets.bottom, 12) },
      ]}
    >
      {children}
    </View>
  );
}
