import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import type React from "react";
import {
  Check,
  Download,
  MoreHorizontal,
  RefreshCw,
  X,
} from "lucide-react-native";

import { MobileLibraryCoverPlaceholder } from "../../components/library/MobileLibraryCoverPlaceholder";
import { MobileLibraryGridSkeleton } from "../../components/library/MobileLibraryGridSkeleton";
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

function ArtworkLoadingStory() {
  return (
    <View className="gap-4">
      <Text className="text-text-primary text-lg font-bold">
        Artwork loading
      </Text>
      <View className="flex-row flex-wrap items-end gap-4">
        {[
          { label: "Square", width: 160, height: 160 },
          { label: "Portrait", width: 112, height: 168 },
          { label: "Compact", width: 56, height: 56 },
        ].map(({ label, width, height }) => (
          <View key={label} className="gap-2">
            <View
              className="overflow-hidden rounded-xl"
              style={{ height, width }}
            >
              <MobileLibraryCoverPlaceholder ready={false} />
            </View>
            <Text className="text-text-muted text-xs">{label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export const ArtworkLoadingLight = {
  parameters: { theme: "light" },
  render: () => <ArtworkLoadingStory />,
};

export const ArtworkLoadingDark = {
  parameters: { theme: "dark" },
  render: () => <ArtworkLoadingStory />,
};

function ArtworkShelfLoadingStory() {
  return (
    <View className="gap-4">
      <Text className="text-text-primary text-lg font-bold">
        Library loading
      </Text>
      <MobileLibraryGridSkeleton label="Loading library" rowCount={1} />
    </View>
  );
}

export const ArtworkShelfLoadingLight = {
  parameters: { theme: "light" },
  render: () => <ArtworkShelfLoadingStory />,
};

export const ArtworkShelfLoadingDark = {
  parameters: { theme: "dark" },
  render: () => <ArtworkShelfLoadingStory />,
};

export const StateMatrix = {
  render: () => <StateMatrixStory />,
};
