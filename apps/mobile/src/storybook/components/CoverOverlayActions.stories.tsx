import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import type React from "react";
import {
  Check,
  Download,
  MoreHorizontal,
  RefreshCw,
  X,
} from "lucide-react-native";

import { coverOverlayActionStylesByTheme } from "../../features/sources/coverOverlayActionStyles";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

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
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const styles = useThemedStyles(coverOverlayActionStylesByTheme);
  const extraStyle =
    state === "busy"
      ? styles.actionButtonBusy
      : state === "completed"
        ? styles.actionButtonCompleted
        : state === "menu"
          ? styles.actionMenu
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
          styles.actionButton,
          extraStyle,
          state === "retry"
            ? {
                borderColor: colors.status.warning,
                backgroundColor: colors.surface.card,
              }
            : undefined,
          state === "unavailable"
            ? {
                backgroundColor: colors.surface.raised,
                borderColor: colors.border.default,
              }
            : undefined,
        ]}
      >
        {children}
      </TouchableOpacity>
    </View>
  );
}

function StateMatrixStory() {
  const { colors } = useMobileTheme();

  return (
    <View className="gap-3 bg-surface-canvas p-4">
      <ActionState label="Default">
        <Download size={15} color={colors.text.inverse} />
      </ActionState>
      <ActionState label="Menu" state="menu">
        <MoreHorizontal size={15} color={colors.text.inverse} />
      </ActionState>
      <ActionState label="Busy" state="busy">
        <ActivityIndicator size="small" color={colors.action.infoBg} />
      </ActionState>
      <ActionState label="Completed" state="completed">
        <Check size={15} color={colors.status.success} />
      </ActionState>
      <ActionState label="Retry" state="retry">
        <RefreshCw size={15} color={colors.status.warning} />
      </ActionState>
      <ActionState label="Unavailable" state="unavailable">
        <X size={15} color={colors.text.muted} />
      </ActionState>
    </View>
  );
}

export const StateMatrix = {
  render: () => <StateMatrixStory />,
};
