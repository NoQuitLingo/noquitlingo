import type { ComponentProps } from "react";
import { StyleSheet, View, type ColorValue } from "react-native";
import { AlertCircle, BookOpen } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { MobileTabBarButton } from "../../navigation/MobileTabBarButton";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { useMobileContentUploadSnapshot } from "./MobileContentUploadProvider";

interface MobileLibraryUploadTabIconViewProps {
  color: ColorValue;
  size: number;
  hasFailures: boolean;
}

export function MobileLibraryUploadTabIconView({
  color,
  size,
  hasFailures,
}: MobileLibraryUploadTabIconViewProps) {
  const { colors } = useMobileTheme();

  return (
    <View style={styles.shell}>
      <BookOpen color={color} size={size} />
      {hasFailures ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            styles.indicator,
            {
              backgroundColor: colors.surface.canvas,
              borderColor: colors.surface.canvas,
            },
          ]}
          testID="library-upload-attention-indicator"
        >
          <AlertCircle color={colors.status.error} size={10} strokeWidth={3} />
        </View>
      ) : null}
    </View>
  );
}

export function MobileLibraryUploadTabIcon({
  color,
  size,
}: {
  color: ColorValue;
  size: number;
}) {
  const snapshot = useMobileContentUploadSnapshot();

  return (
    <MobileLibraryUploadTabIconView
      color={color}
      size={size}
      hasFailures={snapshot.failedCount > 0}
    />
  );
}

export function MobileLibraryUploadTabButton(
  props: ComponentProps<typeof MobileTabBarButton>,
) {
  const { t } = useI18n();
  const snapshot = useMobileContentUploadSnapshot();
  const accessibilityLabel = snapshot.isActive
    ? t("sources:uploads.mobile.tabUploading")
    : snapshot.failedCount > 0
      ? t("sources:uploads.mobile.tabAttention")
      : t("navigation:tabs.library");

  return (
    <MobileTabBarButton {...props} accessibilityLabel={accessibilityLabel} />
  );
}

const styles = StyleSheet.create({
  shell: {
    alignItems: "center",
    height: 20,
    justifyContent: "center",
    position: "relative",
    width: 24,
  },
  indicator: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1.5,
    height: 13,
    justifyContent: "center",
    position: "absolute",
    end: -2,
    top: -3,
    width: 13,
  },
});
