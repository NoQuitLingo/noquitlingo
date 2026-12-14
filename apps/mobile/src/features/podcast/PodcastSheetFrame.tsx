import type { ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type DimensionValue,
  type ViewStyle,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { ReflowPane } from "../../../modules/reading-end-anchor";
import {
  modalStatusCorner,
  modalSupportedOrientations,
  useIOSKeyboardInset,
  useModalFrame,
  useModalInsets,
} from "../../components/ui/modalLayout";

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
  noticeHost,
  onShow,
  embedded = false,
  inPlayer = false,
}: {
  children: ReactNode | ((layout: {
    upperPadding?: ViewStyle;
    footerMaxHeight?: number;
  }) => ReactNode);
  dragHeader?: ReactNode;
  dismissible?: boolean;
  height?: DimensionValue;
  maxHeight?: DimensionValue;
  motion: ReturnType<typeof useModalSheetMotion>;
  testIDPrefix: string;
  noticeHost?: ReactNode;
  onShow?: () => void;
  /** Present inside a bounded player preview instead of the device window. */
  embedded?: boolean;
  /** The full player already owns a presentation surface above the stack. */
  inPlayer?: boolean;
}) {
  const insets = useModalInsets();
  const frame = useModalFrame();
  const { height: windowHeight, width } = frame;
  const compact = !embedded && Platform.OS === "ios" && windowHeight < (width > windowHeight ? 500 : 720);
  const styles = useThemedStyles(sheetStyles);
  const avoidKeyboard = !embedded && Platform.OS === "ios" && motion.presented;
  const top = Math.max(insets.top, 16);
  const { inset: keyboardInset, hostStyle } = useIOSKeyboardInset(
    avoidKeyboard,
    frame,
    !motion.backdropVisible,
    typeof height === "number" ? { height, top } : undefined,
  );
  const SheetHost = Platform.OS === "ios" ? Animated.View : KeyboardAvoidingView;
  const bottom = embedded ? 20 : keyboardInset > 0 && typeof height === "number" ? 6 : insets.bottom;
  // In a stacked chooser the list can reach the camera and clock, but
  // the footer sits below both. Let the form use the entire keyboard width.
  const corner = !embedded && typeof children === "function"
    ? modalStatusCorner(frame, insets)
    : 0;
  const belowCorner = windowHeight - keyboardInset - 2 * corner;
  const separateInsets = corner > 0 && belowCorner - bottom >= 120;
  const upperPadding = separateInsets && (typeof height !== "number" || height > belowCorner)
    ? insets.sidePadding
    : undefined;

  const backdrop = (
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
  );
  const header = dismissible ? (
    <GestureDetector gesture={motion.gesture}>
      <View
        testID={`${testIDPrefix}-drag-area`}
        accessible={false}
        importantForAccessibility="no"
      >
        <View
          testID={`${testIDPrefix}-drag-handle`}
          style={[
            styles.handleArea,
            compact && dragHeader != null && { minHeight: 20 },
          ]}
        >
          <View style={styles.handle} />
        </View>
        <View style={upperPadding}>{dragHeader}</View>
      </View>
    </GestureDetector>
  ) : dragHeader;
  const sheet = (
      <Animated.View
        testID={`${testIDPrefix}-sheet`}
        pointerEvents={motion.backdropVisible ? "auto" : "none"}
        accessibilityElementsHidden={!motion.backdropVisible}
        importantForAccessibility={
          motion.backdropVisible ? "auto" : "no-hide-descendants"
        }
        style={[
          !avoidKeyboard && styles.sheet,
          !embedded && !separateInsets && insets.sidePadding,
          {
            height,
            maxHeight,
            // Fixed-height sheets must shrink into the space above the keyboard.
            flexShrink: typeof height === "number" ? 1 : 0,
            paddingBottom: bottom,
          },
          motion.sheetStyle,
        ]}
      >
        {/* A filler below the sheet can lag one frame during keyboard
            resizing. Extend the moving sheet's own background instead. */}
        {avoidKeyboard && (
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              styles.sheet,
              { bottom: -Math.max(windowHeight, width) },
            ]}
          />
        )}
        {typeof children === "function" ? (
          <ReflowPane style={styles.pane}>
            {header}
            {children({
              upperPadding,
              footerMaxHeight: separateInsets ? belowCorner - bottom : undefined,
            })}
          </ReflowPane>
        ) : <>{header}{children}</>}
      </Animated.View>
  );

  if (embedded) {
    // The preview owns the accessibility boundary so its outer Back stays reachable.
    return motion.presented ? (
      <View pointerEvents="box-none" style={styles.embedded}>
        {backdrop}
        {sheet}
      </View>
    ) : null;
  }

  // Only the sheet moves with the keyboard. The scrim always fills the
  // host, even while iOS is rotating or transferring the first responder.
  const content = (
    <>
      {backdrop}
      <SheetHost
        pointerEvents="box-none"
        {...(Platform.OS !== "ios" ? { behavior: "padding" as const } : {})}
        style={[
          styles.root,
          { paddingTop: top },
          Platform.OS === "ios" && { maxHeight: windowHeight },
          Platform.OS === "ios" && hostStyle,
        ]}
      >
        {sheet}
        {noticeHost}
      </SheetHost>
    </>
  );
  if (inPlayer && Platform.OS === "ios") {
    // A second presentation controller can move offscreen on a panel
    // change with a focused input. Keep it in the player's own window.
    return motion.presented ? (
      <View
        testID={testIDPrefix}
        accessibilityViewIsModal
        onAccessibilityEscape={dismissible ? motion.close : undefined}
        style={styles.embedded}
      >
        {content}
      </View>
    ) : null;
  }

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      testID={testIDPrefix}
      transparent
      hardwareAccelerated
      statusBarTranslucent
      navigationBarTranslucent
      presentationStyle="overFullScreen"
      animationType="none"
      visible={motion.presented}
      onShow={onShow}
      onRequestClose={() => {
        if (dismissible) motion.close();
      }}
    >
      <GestureHandlerRootView accessibilityViewIsModal style={styles.root}>
        {content}
      </GestureHandlerRootView>
    </Modal>
  );
}

const sheetStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  pane: { flex: 1 },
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
