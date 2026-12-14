import type { ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { modalSupportedOrientations, useModalInsets } from "../../../components/ui/modalLayout";

import { NativeNoticeHost } from "../../../components/ui/NativeNoticeHost";
import { useMobileWindowBottomInset } from "../../../lib/mobileWindowInsets";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";

/** One full-screen RN window and one keyboard avoider own the form geometry.
 * Android edge-to-edge dialogs cannot rely on native adjustResize alone.
 * Keep screen-coordinate keyboard events aligned with this modal's root.
 */
export function AudiobookAddSheetFrame({
  children,
  dismissible,
  onClosed,
  onDismiss,
  visible,
}: {
  children: ReactNode;
  dismissible: boolean;
  onClosed?: () => void;
  onDismiss: () => void;
  visible: boolean;
}) {
  const insets = useModalInsets();
  const bottomInset = useMobileWindowBottomInset();
  const styles = useThemedStyles(frameStyles);

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      animationType="fade"
      hardwareAccelerated
      navigationBarTranslucent
      presentationStyle="overFullScreen"
      statusBarTranslucent
      onDismiss={onClosed}
      onRequestClose={dismissible ? onDismiss : undefined}
      transparent
      visible={visible}
    >
      <KeyboardAvoidingView
        accessibilityViewIsModal
        behavior="padding"
        style={[styles.root, { paddingTop: Math.max(insets.top, 16) }]}
        testID="audiobook-add-keyboard-container"
      >
        <Pressable
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          disabled={!dismissible}
          onPress={onDismiss}
          style={styles.backdrop}
          testID="audiobook-add-backdrop"
        />
        <View
          style={[
            styles.sheet,
            insets.sidePadding,
            { paddingBottom: Math.max(bottomInset, 12) },
          ]}
          testID="audiobook-add-sheet"
        >
          {children}
        </View>
        <NativeNoticeHost />
      </KeyboardAvoidingView>
    </Modal>
  );
}

const frameStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
  },
  sheet: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    // Resolve against the space above the keyboard, not the full app window.
    maxHeight: "85%",
    flexShrink: 1,
    overflow: "hidden",
  },
}));
