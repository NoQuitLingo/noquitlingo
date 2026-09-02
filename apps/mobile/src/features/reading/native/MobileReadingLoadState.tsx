import React from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
type MobileReadingLoadStateProps = {
  error: string | null;
  isMigrationBlocked?: boolean;
  onRetry: () => void;
  onBack: () => void;
};

export function MobileReadingLoadState({
  error,
  isMigrationBlocked = false,
  onRetry,
  onBack,
}: MobileReadingLoadStateProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  if (!error) {
    return (
      <View style={themedStyles.page}>
        <ActivityIndicator
          testID="mobile-reading-loading-indicator"
          accessibilityLabel="Loading book"
          size="large"
          color={colors.text.primary}
        />
      </View>
    );
  }

  return (
    <View style={themedStyles.page}>
      <View
        testID="mobile-reading-load-error"
        accessibilityLabel="Book load error"
        accessibilityRole="alert"
        style={themedStyles.card}
      >
        <Text style={themedStyles.eyebrow}>
          {isMigrationBlocked ? "Learning migration" : "Reading"}
        </Text>
        <Text style={themedStyles.title}>Book unavailable</Text>
        <Text style={themedStyles.message}>{error}</Text>
        <View style={themedStyles.actions}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Try loading book again"
            onPress={onRetry}
            style={themedStyles.primaryButton}
          >
            <Text style={themedStyles.primaryButtonText}>Try again</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Back to library"
            onPress={onBack}
            style={themedStyles.secondaryButton}
          >
            <Text style={themedStyles.secondaryButtonText}>
              Back to library
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  page: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    backgroundColor: colors.surface.canvas,
  },
  card: {
    width: "100%",
    maxWidth: 480,
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    borderRadius: 20,
    paddingHorizontal: 24,
    paddingVertical: 28,
    backgroundColor: colors.surface.card,
  },
  eyebrow: {
    color: colors.action.primaryBg,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    marginTop: 10,
    color: colors.text.primary,
    fontSize: 24,
    fontWeight: "700",
    textAlign: "center",
  },
  message: {
    marginTop: 12,
    color: colors.text.secondary,
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center",
  },
  actions: {
    width: "100%",
    marginTop: 24,
    gap: 10,
  },
  primaryButton: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    backgroundColor: colors.action.primaryBg,
  },
  primaryButtonText: {
    color: colors.action.primaryFg,
    fontSize: 15,
    fontWeight: "700",
  },
  secondaryButton: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border.default,
    borderRadius: 14,
    backgroundColor: colors.surface.raised,
  },
  secondaryButtonText: {
    color: colors.text.primary,
    fontSize: 15,
    fontWeight: "700",
  },
}));
