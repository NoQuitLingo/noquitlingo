import { useMemo, useRef } from "react";
import {
  AccessibilityInfo,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { modalSupportedOrientations, useModalInsets } from "./modalLayout";
import { X } from "lucide-react-native";

import { radiusTokens, rgbaToken, spacingTokens } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { getScrollableAlertMaxHeight } from "./scrollableAlertLayout";
import { StyledPressable } from "./StyledPressable";
import { useModalSheetMotion } from "./useModalSheetMotion";

export function NativeAlertDetailsSheet({
  visible,
  title,
  summary,
  content,
  closeLabel,
  onClose,
  onDismiss,
}: {
  visible: boolean;
  title: string;
  summary?: string;
  content: string;
  closeLabel: string;
  onClose: () => void;
  onDismiss: () => void;
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(sheetStyles);
  const { height, fontScale } = useWindowDimensions();
  const insets = useModalInsets();
  const maxHeight = Math.min(
    getScrollableAlertMaxHeight(height, fontScale),
    height - insets.top - spacingTokens.sm,
  );
  const motion = useModalSheetMotion(visible, onClose, maxHeight);
  const lines = useMemo(() => content.split("\n"), [content]);
  const heading = useRef<Text>(null);

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      transparent
      presentationStyle="overFullScreen"
      animationType="none"
      visible={motion.presented}
      onShow={() => {
        if (heading.current) {
          AccessibilityInfo.sendAccessibilityEvent?.(heading.current, "focus");
        }
      }}
      onRequestClose={motion.close}
      onDismiss={onDismiss}
      testID="native-alert-details-modal"
    >
      <GestureHandlerRootView style={styles.root}>
        <View
          accessibilityViewIsModal
          onAccessibilityEscape={motion.close}
          style={styles.root}
        >
          <Animated.View
            pointerEvents="none"
            style={[styles.backdrop, motion.backdropStyle]}
          />
          <Animated.View
            pointerEvents={motion.backdropVisible ? "auto" : "none"}
            accessibilityElementsHidden={!motion.backdropVisible}
            style={[
              styles.sheet,
              insets.sidePadding,
              { maxHeight, paddingBottom: insets.bottom },
              motion.sheetStyle,
            ]}
          >
            <GestureDetector gesture={motion.gesture}>
              <View collapsable={false} testID="native-alert-details-drag-area">
                <View style={styles.handleArea}>
                  <View style={styles.handle} />
                </View>
                <View style={styles.header}>
                  <Text
                    ref={heading}
                    accessibilityRole="header"
                    style={styles.title}
                  >
                    {title}
                  </Text>
                  <StyledPressable
                    accessibilityRole="button"
                    accessibilityLabel={closeLabel}
                    onPress={motion.close}
                    style={({ pressed }) => [
                      styles.closeButton,
                      pressed && styles.closePressed,
                    ]}
                  >
                    <X size={18} color={colors.text.secondary} />
                  </StyledPressable>
                </View>
                {summary ? <Text style={styles.summary}>{summary}</Text> : null}
              </View>
            </GestureDetector>
            <FlatList
              data={lines}
              renderItem={({ item }) => (
                <Text style={styles.detail}>{item}</Text>
              )}
              style={styles.list}
              contentContainerStyle={styles.listContent}
              showsVerticalScrollIndicator
            />
          </Animated.View>
        </View>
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
    borderTopLeftRadius: radiusTokens.xxl,
    borderTopRightRadius: radiusTokens.xxl,
    overflow: "hidden",
  },
  handleArea: { alignItems: "center", paddingVertical: spacingTokens.sm },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border.strong,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacingTokens.md,
    paddingHorizontal: spacingTokens.xl,
  },
  title: {
    flex: 1,
    fontSize: 20,
    fontWeight: "600",
    color: colors.text.primary,
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
    backgroundColor: colors.action.secondaryBg,
  },
  closePressed: { backgroundColor: colors.action.secondaryBgPressed },
  summary: {
    color: colors.text.secondary,
    fontSize: 15,
    paddingHorizontal: spacingTokens.xl,
    marginTop: spacingTokens.xs,
  },
  list: { flexGrow: 0, flexShrink: 1 },
  listContent: { gap: spacingTokens.md, padding: spacingTokens.xl },
  detail: { color: colors.text.primary, fontSize: 16 },
}));
