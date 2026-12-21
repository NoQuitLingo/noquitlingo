import { View } from "react-native";
import { ChromeText as Text } from "./ChromeText";
import type { ReactNode } from "react";
import { useMobileTheme } from "../../theme/mobileThemeContext";

type ChipVariant = "neutral" | "primary" | "success" | "danger" | "dangerSoft";

interface ChipProps {
  label: string;
  variant?: ChipVariant;
  icon?: ReactNode;
  className?: string;
}

export function Chip({
  label,
  variant = "neutral",
  icon,
  className,
}: ChipProps) {
  const { statusTextStyle, statusViewStyle } = useMobileTheme();

  return (
    <View
      className={`rounded-md border px-2 py-0.5 flex-row items-center ${className || ""}`.trim()}
      style={statusViewStyle(variant)}
    >
      {icon ? icon : null}
      <Text
        className={`${icon ? "ms-1 " : ""}text-[10px] font-mono uppercase`}
        style={statusTextStyle(variant)}
      >
        {label}
      </Text>
    </View>
  );
}
