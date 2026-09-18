import {
  ActivityIndicator,
  StyleSheet,
  View,
  type ColorValue,
} from "react-native";
import { AlertCircle, BookOpen } from "lucide-react-native";

import { useMobileTheme } from "../../theme/mobileThemeContext";
import { useMobileContentUploads } from "./MobileContentUploadProvider";

interface MobileSourcesUploadTabIconViewProps {
  color: ColorValue;
  size: number;
  isActive: boolean;
  hasFailures: boolean;
}

export function MobileSourcesUploadTabIconView({
  color,
  size,
  isActive,
  hasFailures,
}: MobileSourcesUploadTabIconViewProps) {
  const { colors } = useMobileTheme();

  return (
    <View style={styles.shell}>
      <BookOpen color={color} size={size} />
      {isActive ? (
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
          testID="sources-upload-active-indicator"
        >
          <ActivityIndicator color={colors.action.primaryBg} size={9} />
        </View>
      ) : hasFailures ? (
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
          testID="sources-upload-attention-indicator"
        >
          <AlertCircle color={colors.status.error} size={10} strokeWidth={3} />
        </View>
      ) : null}
    </View>
  );
}

export function MobileSourcesUploadTabIcon({
  color,
  size,
}: {
  color: ColorValue;
  size: number;
}) {
  const { snapshot } = useMobileContentUploads();

  return (
    <MobileSourcesUploadTabIconView
      color={color}
      size={size}
      isActive={snapshot.isActive}
      hasFailures={snapshot.failedCount > 0}
    />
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
