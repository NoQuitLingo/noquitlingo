import type { ReactNode } from "react";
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
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

/** Keep the RN list/form and its draggable header in one gesture-enabled modal. */
export function PodcastPlaylistSheetFrame({
  children,
  header,
  expanded,
  onClose,
  visible,
}: {
  children: ReactNode;
  header: ReactNode;
  expanded: boolean;
  onClose: () => void;
  visible: boolean;
}) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const styles = useThemedStyles(sheetStyles);
  const motion = useModalSheetMotion(visible, onClose, height);

  return (
    <Modal
      testID="playlist-modal"
      transparent
      hardwareAccelerated
      statusBarTranslucent
      navigationBarTranslucent
      presentationStyle="overFullScreen"
      animationType="none"
      visible={motion.presented}
      onRequestClose={motion.close}
    >
      <GestureHandlerRootView style={styles.root}>
        <KeyboardAvoidingView
          accessibilityViewIsModal
          behavior="padding"
          style={[styles.root, { paddingTop: Math.max(insets.top, 16) }]}
        >
          <Animated.View
            style={[StyleSheet.absoluteFill, motion.backdropStyle]}
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
          >
            <Pressable
              testID="playlist-modal-backdrop"
              accessible={false}
              importantForAccessibility="no"
              pointerEvents={motion.backdropVisible ? "auto" : "none"}
              onPress={motion.close}
              style={styles.backdrop}
            />
          </Animated.View>
          <Animated.View
            testID="playlist-modal-sheet"
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
            accessibilityElementsHidden={!motion.backdropVisible}
            importantForAccessibility={
              motion.backdropVisible ? "auto" : "no-hide-descendants"
            }
            style={[
              styles.sheet,
              {
                height: expanded ? "90%" : "65%",
                paddingBottom: insets.bottom,
              },
              motion.sheetStyle,
            ]}
          >
            <GestureDetector gesture={motion.gesture}>
              <View
                testID="playlist-modal-drag-area"
                accessible={false}
                importantForAccessibility="no"
                style={styles.dragArea}
              >
                <View style={styles.handleArea}>
                  <View style={styles.handle} />
                </View>
                {header}
              </View>
            </GestureDetector>
            {children}
          </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const sheetStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.28),
  },
  sheet: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: "100%",
    overflow: "hidden",
  },
  dragArea: { minHeight: 44 },
  handleArea: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
  },
  handle: {
    backgroundColor: colors.action.secondaryBg,
    borderRadius: 999,
    height: 4,
    width: 42,
  },
}));
