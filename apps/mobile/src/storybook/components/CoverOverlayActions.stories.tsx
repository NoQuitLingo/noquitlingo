import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import type React from "react";
import { Check, Download, MoreHorizontal, RefreshCw, X } from "lucide-react-native";

import {
  coverOverlayActionIconColor,
  coverOverlayActionStyles,
} from "../../features/sources/coverOverlayActionStyles";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens } from "../../styles/tokens";

const meta = {
  title: "Components/Mobile/Cover Overlay Actions",
};

export default meta;

function ActionState({
  label,
  state,
  children,
}: {
  label: string;
  state?: "busy" | "completed" | "retry" | "unavailable" | "menu";
  children: React.ReactNode;
}) {
  const extraStyle =
    state === "busy"
      ? coverOverlayActionStyles.actionButtonBusy
      : state === "completed"
        ? coverOverlayActionStyles.actionButtonCompleted
        : state === "menu"
          ? coverOverlayActionStyles.actionMenu
          : undefined;

  return (
    <View
      className="flex-row items-center justify-between rounded-xl border border-border-default bg-surface-card px-4 py-3"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-text-secondary text-xs font-bold">{label}</Text>
      <TouchableOpacity
        accessibilityLabel={label}
        accessibilityRole="button"
        disabled={state === "unavailable"}
        style={[
          coverOverlayActionStyles.actionButton,
          extraStyle,
          state === "retry"
            ? { borderColor: colorTokens.status.warning, backgroundColor: colorTokens.surface.card }
            : undefined,
          state === "unavailable"
            ? { backgroundColor: colorTokens.surface.raised, borderColor: colorTokens.border.default }
            : undefined,
        ]}
      >
        {children}
      </TouchableOpacity>
    </View>
  );
}

export const StateMatrix = {
  render: () => (
    <View className="gap-3 bg-surface-canvas p-4">
      <ActionState label="Default">
        <Download size={15} color={coverOverlayActionIconColor} />
      </ActionState>
      <ActionState label="Menu" state="menu">
        <MoreHorizontal size={15} color={coverOverlayActionIconColor} />
      </ActionState>
      <ActionState label="Busy" state="busy">
        <ActivityIndicator size="small" color={colorTokens.action.infoBg} />
      </ActionState>
      <ActionState label="Completed" state="completed">
        <Check size={15} color={colorTokens.status.success} />
      </ActionState>
      <ActionState label="Retry" state="retry">
        <RefreshCw size={15} color={colorTokens.status.warning} />
      </ActionState>
      <ActionState label="Unavailable" state="unavailable">
        <X size={15} color={colorTokens.text.muted} />
      </ActionState>
    </View>
  ),
};
