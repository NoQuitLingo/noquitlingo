import React from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { colorTokens } from "../../../styles/tokens";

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
  if (!error) {
    return (
      <View style={styles.page}>
        <ActivityIndicator
          testID="mobile-reading-loading-indicator"
          accessibilityLabel="Loading book"
          size="large"
          color={colorTokens.text.primary}
        />
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <View
        testID="mobile-reading-load-error"
        accessibilityLabel="Book load error"
        accessibilityRole="alert"
        style={styles.card}
      >
        <Text style={styles.eyebrow}>
          {isMigrationBlocked ? "Learning migration" : "Reading"}
        </Text>
        <Text style={styles.title}>Book unavailable</Text>
        <Text style={styles.message}>{error}</Text>
        <View style={styles.actions}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Try loading book again"
            onPress={onRetry}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>Try again</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Back to library"
            onPress={onBack}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>Back to library</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    backgroundColor: colorTokens.surface.canvas,
  },
  card: {
    width: "100%",
    maxWidth: 480,
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colorTokens.border.default,
    borderRadius: 20,
    paddingHorizontal: 24,
    paddingVertical: 28,
    backgroundColor: colorTokens.surface.card,
  },
  eyebrow: {
    color: colorTokens.action.primaryBg,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    marginTop: 10,
    color: colorTokens.text.primary,
    fontSize: 24,
    fontWeight: "700",
    textAlign: "center",
  },
  message: {
    marginTop: 12,
    color: colorTokens.text.secondary,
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
    backgroundColor: colorTokens.action.primaryBg,
  },
  primaryButtonText: {
    color: colorTokens.action.primaryFg,
    fontSize: 15,
    fontWeight: "700",
  },
  secondaryButton: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colorTokens.border.default,
    borderRadius: 14,
    backgroundColor: colorTokens.surface.raised,
  },
  secondaryButtonText: {
    color: colorTokens.text.primary,
    fontSize: 15,
    fontWeight: "700",
  },
});
