import { View } from "react-native";
import type { ReactNode } from "react";
import type { ViewStyle } from "react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";

type CardVariant = "default" | "elevated" | "subtle" | "glass" | "softGlass";

interface SurfaceCardProps {
  children: ReactNode;
  className?: string;
  style?: ViewStyle | ViewStyle[];
  variant?: CardVariant;
}

const variantSurfaceMap: Record<
  CardVariant,
  "card" | "elevatedCard" | "subtleCard" | "glassCard" | "softGlassCard"
> = {
  default: "card",
  elevated: "elevatedCard",
  subtle: "subtleCard",
  glass: "glassCard",
  softGlass: "softGlassCard",
};

export function SurfaceCard({
  children,
  className,
  style,
  variant = "default",
}: SurfaceCardProps) {
  const { surfaces } = useMobileTheme();

  return (
    <View
      className={`rounded-2xl border p-4 ${className || ""}`.trim()}
      style={[surfaces[variantSurfaceMap[variant]], style].flat()}
    >
      {children}
    </View>
  );
}
