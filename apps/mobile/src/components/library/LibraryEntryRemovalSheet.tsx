import { useEffect, useRef } from "react";
import {
  AccessibilityInfo,
  findNodeHandle,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { modalSupportedOrientations, useModalInsets } from "../ui/modalLayout";
import { useI18n } from "@noquitlingo/i18n/react";
import type { useLibraryEntryRemoval } from "@noquitlingo/shared";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { StyledPressable } from "../ui/StyledPressable";

/** The default wrapper remains for callers without an existing native modal. */
export function LibraryEntryRemovalSheet(
  props: ReturnType<typeof useLibraryEntryRemoval>,
) {
  const { selection, isRemoving } = props.data;
  if (!selection) return null;
  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      transparent
      animationType="fade"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => {
        if (!isRemoving) props.actions.cancel(selection);
      }}
      visible
      testID="library-entry-removal-modal"
    >
      <LibraryEntryRemovalContent {...props} />
    </Modal>
  );
}

/** Presentation only: the shared owner admits and retires the exact selection.
 * Can be hosted inside an existing modal without competing native windows. */
export function LibraryEntryRemovalContent({
  data: { selection, isRemoving, failed },
  actions,
}: ReturnType<typeof useLibraryEntryRemoval>) {
  const { t } = useI18n();
  const styles = useThemedStyles(removalStyles);
  const insets = useModalInsets(16);
  const heading = useRef<Text>(null);
  useEffect(() => {
    if (!selection) return;
    const frame = requestAnimationFrame(() => {
      const node = findNodeHandle(heading.current);
      if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
    });
    return () => cancelAnimationFrame(frame);
  }, [selection]);
  if (!selection) return null;

  const cancel = () => {
    if (!isRemoving) actions.cancel(selection);
  };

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
        disabled={isRemoving}
        onPress={cancel}
        style={styles.backdrop}
        testID="library-entry-removal-backdrop"
      />
      <View style={styles.sheet}>
        <ScrollView contentContainerStyle={styles.copy} style={styles.scroll}>
          <Text ref={heading} accessibilityRole="header" style={styles.title}>
            {t("content:libraryRemoval.title", {
              title: selection.target.title,
            })}
          </Text>
          <Text style={styles.message}>
            {t("content:libraryRemoval.message", {
              title: selection.target.title,
            })}
          </Text>
          {failed ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              style={styles.failure}
            >
              {t("content:libraryRemoval.failed")}
            </Text>
          ) : null}
        </ScrollView>
        <View style={styles.actions}>
          <StyledPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: isRemoving, busy: isRemoving }}
            disabled={isRemoving}
            onPress={() => {
              if (!isRemoving) void actions.confirm(selection);
            }}
            style={({ pressed }) => [
              styles.button,
              styles.removeButton,
              pressed ? styles.pressed : null,
              isRemoving ? styles.disabled : null,
            ]}
          >
            <Text style={styles.removeText}>
              {t(
                isRemoving
                  ? "content:libraryRemoval.pending"
                  : "content:libraryRemoval.confirm",
              )}
            </Text>
          </StyledPressable>
          <StyledPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: isRemoving }}
            disabled={isRemoving}
            onPress={cancel}
            style={({ pressed }) => [
              styles.button,
              pressed ? styles.pressed : null,
              isRemoving ? styles.disabled : null,
            ]}
          >
            <Text style={styles.cancelText}>{t("common:actions.cancel")}</Text>
          </StyledPressable>
        </View>
      </View>
    </View>
  );
}

const removalStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 16 },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
  },
  sheet: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 1),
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
  removeButton: { backgroundColor: rgbaToken(colors.status.errorRgb, 0.12) },
  pressed: { backgroundColor: colors.surface.cardHover },
  disabled: { opacity: 0.55 },
  removeText: { color: colors.status.error, fontSize: 15, fontWeight: "700" },
  cancelText: { color: colors.text.primary, fontSize: 15, fontWeight: "600" },
}));
