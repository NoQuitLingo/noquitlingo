import type { ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  View,
  type DimensionValue,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NativeNoticeHost } from "../../components/ui/NativeNoticeHost";
import type { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export function PodcastSheetFrame({
  children,
  dragHeader,
  dismissible = true,
  height,
  maxHeight = "100%",
  motion,
  testIDPrefix,
  showNotices = false,
  embedded = false,
}: {
  children: ReactNode;
  dragHeader?: ReactNode;
  dismissible?: boolean;
  height?: DimensionValue;
  maxHeight?: DimensionValue;
  motion: ReturnType<typeof useModalSheetMotion>;
  testIDPrefix: string;
  showNotices?: boolean;
  /** Present inside a bounded player preview instead of the device window. */
  embedded?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const styles = useThemedStyles(sheetStyles);

  const content = (
    <>
      <Animated.View
        style={[StyleSheet.absoluteFill, motion.backdropStyle]}
        pointerEvents={motion.backdropVisible ? "auto" : "none"}
      >
        <Pressable
          testID={`${testIDPrefix}-backdrop`}
          accessible={false}
          importantForAccessibility="no"
          pointerEvents={motion.backdropVisible ? "auto" : "none"}
          onPress={dismissible ? motion.close : undefined}
          style={styles.backdrop}
        />
      </Animated.View>
      <Animated.View
        testID={`${testIDPrefix}-sheet`}
        pointerEvents={motion.backdropVisible ? "auto" : "none"}
        accessibilityElementsHidden={!motion.backdropVisible}
        importantForAccessibility={
          motion.backdropVisible ? "auto" : "no-hide-descendants"
        }
        style={[
          styles.sheet,
          { height, maxHeight, paddingBottom: embedded ? 20 : insets.bottom },
          motion.sheetStyle,
        ]}
      >
        {dismissible ? (
          <GestureDetector gesture={motion.gesture}>
            <View
              testID={`${testIDPrefix}-drag-area`}
              accessible={false}
              importantForAccessibility="no"
            >
              <View
                testID={`${testIDPrefix}-drag-handle`}
                style={styles.handleArea}
              >
                <View style={styles.handle} />
              </View>
              {dragHeader}
            </View>
          </GestureDetector>
        ) : (
          dragHeader
        )}
        {children}
      </Animated.View>
    </>
  );

  if (embedded) {
    // The preview owns the accessibility boundary so its outer Back stays reachable.
    return motion.presented ? (
      <View pointerEvents="box-none" style={styles.embedded}>
        {content}
      </View>
    ) : null;
  }

  return (
    <Modal
      testID={testIDPrefix}
      transparent
      hardwareAccelerated
      statusBarTranslucent
      navigationBarTranslucent
      presentationStyle="overFullScreen"
      animationType="none"
      visible={motion.presented}
      onRequestClose={() => {
        if (dismissible) motion.close();
      }}
    >
      <GestureHandlerRootView style={styles.root}>
        <KeyboardAvoidingView
          accessibilityViewIsModal
          behavior="padding"
          style={[styles.root, { paddingTop: Math.max(insets.top, 16) }]}
        >
          {content}
          {showNotices ? <NativeNoticeHost /> : null}
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const sheetStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  embedded: { ...StyleSheet.absoluteFill, justifyContent: "flex-end" },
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
    overflow: "hidden",
  },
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
