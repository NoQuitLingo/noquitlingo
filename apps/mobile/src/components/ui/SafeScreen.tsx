import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Edge } from "react-native-safe-area-context";
import { useMobileTheme } from "../../theme/mobileThemeContext";

type SafeScreenProps = {
  children: ReactNode;
  className?: string;
  edges?: Edge[];
  style?: StyleProp<ViewStyle>;
};

export function SafeScreen({
  children,
  className,
  edges = ["top", "left", "right"],
  style,
}: SafeScreenProps) {
  const { surfaces } = useMobileTheme();

  return (
    <SafeAreaView
      edges={edges}
      className={`flex-1 bg-surface-canvas ${className || ""}`.trim()}
      style={[surfaces.page, style]}
    >
      {children}
    </SafeAreaView>
  );
}
