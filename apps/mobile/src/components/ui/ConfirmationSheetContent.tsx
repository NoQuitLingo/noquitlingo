import { useEffect, useRef } from "react";
import {
  AccessibilityInfo,
  findNodeHandle,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import type { ConfirmationSheetProps } from "./ConfirmationSheet.shared";
import { useModalInsets } from "./modalLayout";
import { StyledPressable } from "./StyledPressable";

/** The original in-window presentation for embedded content and non-native targets. */
export function ConfirmationSheetContent({
  title,
  message,
  cancelLabel,
  confirmLabel,
  busy = false,
  destructive,
  failure,
  onCancel,
  onConfirm,
  testID = "confirmation",
}: ConfirmationSheetProps) {
  const styles = useThemedStyles(sheetStyles);
  const insets = useModalInsets(16);
  const heading = useRef<Text>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const node = findNodeHandle(heading.current);
      if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <View
      accessibilityViewIsModal
      style={[
        styles.root,
        insets.sidePadding,
        {
          paddingTop: Math.max(insets.top, 16),
          paddingBottom: Math.max(insets.bottom, 16),
        },
      ]}
    >
      <Pressable
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        disabled={busy}
        onPress={onCancel}
        style={styles.backdrop}
        testID={`${testID}-backdrop`}
      />
      <View style={styles.sheet}>
        <ScrollView contentContainerStyle={styles.copy} style={styles.scroll}>
          <Text ref={heading} accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          {message ? (
            <Text style={styles.message}>
              {typeof message === "string"
                ? message
                : message.before + message.emphasis + message.after}
            </Text>
          ) : null}
          {failure ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              style={styles.failure}
            >
              {failure}
            </Text>
          ) : null}
        </ScrollView>
        <View style={styles.actions}>
          <StyledPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy, busy }}
            disabled={busy}
            onPress={onConfirm}
            style={({ pressed }) => [
              styles.button,
              destructive && styles.destructive,
              pressed &&
                (destructive ? styles.destructivePressed : styles.pressed),
              busy && styles.disabled,
            ]}
          >
            <Text
              style={[styles.label, destructive && styles.destructiveLabel]}
            >
              {confirmLabel}
            </Text>
          </StyledPressable>
          <StyledPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={onCancel}
            style={({ pressed }) => [
              styles.button,
              destructive && styles.secondary,
              pressed &&
                (destructive ? styles.secondaryPressed : styles.pressed),
              busy && styles.disabled,
            ]}
          >
            <Text style={[styles.label, destructive && styles.secondaryLabel]}>
              {cancelLabel}
            </Text>
          </StyledPressable>
        </View>
      </View>
    </View>
  );
}

const sheetStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 16 },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
  },
  sheet: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 24,
    maxHeight: "90%",
    overflow: "hidden",
  },
  scroll: { flexShrink: 1 },
  copy: { padding: 20, gap: 12 },
  title: {
    color: colors.text.primary,
    fontSize: 20,
    fontWeight: "700",
    textAlign: "auto",
  },
  message: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "auto",
  },
  failure: {
    color: colors.status.error,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "auto",
  },
  actions: { paddingHorizontal: 20, paddingBottom: 20, gap: 8 },
  button: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  secondary: { minHeight: 48, backgroundColor: colors.action.secondaryBg },
  secondaryPressed: { backgroundColor: colors.action.secondaryBgPressed },
  destructive: {
    minHeight: 48,
    backgroundColor: colors.action.destructiveBgHover,
  },
  destructivePressed: { backgroundColor: colors.action.destructiveBgPressed },
  pressed: { backgroundColor: colors.surface.cardHover },
  disabled: { opacity: 0.55 },
  label: { color: colors.text.primary, fontSize: 15, fontWeight: "600" },
  secondaryLabel: { color: colors.action.secondaryFg },
  destructiveLabel: { color: colors.action.destructiveFg },
}));
