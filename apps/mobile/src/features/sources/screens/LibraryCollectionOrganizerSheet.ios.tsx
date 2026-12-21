import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { modalSupportedOrientations, useModalInsets } from "../../../components/ui/modalLayout";

import type { NativeBottomSheetProps } from "../../../components/ui/NativeBottomSheet.types";
import { useModalSheetMotion } from "../../../components/ui/useModalSheetMotion";
import { radiusTokens, rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";

/** SwiftUI's floating sheet leaves space outside its bottom corners on iOS.
 * Present the organizer over the full window so its opaque panel can reach the edge.
 */
export function LibraryCollectionOrganizerSheet({
  backdropTestID,
  backgroundColor,
  children,
  dismissible = true,
  maxDynamicHeightRatio = 0.85,
  onDismiss,
  showDragIndicator = true,
  testID,
  visible,
}: NativeBottomSheetProps) {
  const styles = useThemedStyles(sheetStyles);
  const insets = useModalInsets();
  const { height } = useWindowDimensions();
  const motion = useModalSheetMotion(visible, onDismiss, height);
  const canDismiss = dismissible && motion.backdropVisible;

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      animationType="none"
      onRequestClose={canDismiss ? motion.close : undefined}
      presentationStyle="overFullScreen"
      transparent
      visible={motion.presented}
    >
      <GestureHandlerRootView style={styles.root}>
        <KeyboardAvoidingView
          accessibilityViewIsModal
          behavior="padding"
          onAccessibilityEscape={canDismiss ? motion.close : undefined}
          style={[styles.root, { paddingTop: insets.top }]}
        >
          <Animated.View
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
            style={[StyleSheet.absoluteFill, motion.backdropStyle]}
          >
            <Pressable
              accessible={false}
              disabled={!canDismiss}
              importantForAccessibility="no"
              onPress={canDismiss ? motion.close : undefined}
              style={styles.backdrop}
              testID={backdropTestID}
            />
          </Animated.View>
          <Animated.View
            accessibilityElementsHidden={!motion.backdropVisible}
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
            style={[
              styles.sheet,
              insets.sidePadding,
              { backgroundColor, maxHeight: height * maxDynamicHeightRatio },
              motion.sheetStyle,
            ]}
            testID={testID}
          >
            {canDismiss && showDragIndicator ? (
              <GestureDetector gesture={motion.gesture}>
                <View
                  collapsable={false}
                  style={styles.handleArea}
                  testID="library-collection-organizer-drag-area"
                >
                  <View style={styles.handle} />
                </View>
              </GestureDetector>
            ) : null}
            {children}
          </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const sheetStyles = createThemedStyles(({ colors }) => ({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
  },
  sheet: {
    backgroundColor: colors.surface.card,
    borderTopLeftRadius: radiusTokens.xxl,
    borderTopRightRadius: radiusTokens.xxl,
    flexShrink: 1,
    overflow: "hidden",
  },
  handleArea: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 24,
  },
  handle: {
    backgroundColor: colors.border.strong,
    borderRadius: 2,
    height: 4,
    width: 38,
  },
}));
