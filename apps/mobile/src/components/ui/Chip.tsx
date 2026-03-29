import { Text, View } from "react-native";
import type { ReactNode } from "react";
import { statusToTextStyle, statusToViewStyle } from "../../styles/status";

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
  return (
    <View
      className={`rounded-md border px-2 py-0.5 flex-row items-center ${className || ""}`.trim()}
      style={statusToViewStyle(variant)}
    >
      {icon ? icon : null}
      <Text
        className={`${icon ? "ml-1 " : ""}text-[10px] font-mono uppercase`}
        style={statusToTextStyle(variant)}
      >
        {label}
      </Text>
    </View>
  );
}
