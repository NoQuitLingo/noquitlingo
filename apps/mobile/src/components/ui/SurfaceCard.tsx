import { View } from "react-native";
import type { ReactNode } from "react";
import type { ViewStyle } from "react-native";
import { surfaceStyles } from "../../styles/surfaces";

type CardVariant = "default" | "elevated" | "subtle" | "glass" | "softGlass";

interface SurfaceCardProps {
  children: ReactNode;
  className?: string;
  style?: ViewStyle | ViewStyle[];
  variant?: CardVariant;
}

const variantStyleMap: Record<CardVariant, ViewStyle> = {
  default: surfaceStyles.card,
  elevated: surfaceStyles.elevatedCard,
  subtle: surfaceStyles.subtleCard,
  glass: surfaceStyles.glassCard,
  softGlass: surfaceStyles.softGlassCard,
};

export function SurfaceCard({
  children,
  className,
  style,
  variant = "default",
}: SurfaceCardProps) {
  return (
    <View
      className={`rounded-2xl border p-4 ${className || ""}`.trim()}
      style={[variantStyleMap[variant], style].flat()}
    >
      {children}
    </View>
  );
}
