import { useCallback, useRef } from "react";
import {
  AccessibilityInfo,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { modalSupportedOrientations, useModalInsets } from "./modalLayout";

import { radiusTokens, rgbaToken, spacingTokens } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { getScrollableAlertMaxHeight } from "./scrollableAlertLayout";
import { StyledPressable } from "./StyledPressable";

export function ScrollableNativeAlert({
  title,
  message,
  details,
  confirmLabel,
  onResolve,
}: {
  title: string;
  message?: string;
  details: string;
  confirmLabel: string;
  onResolve: (confirmed: boolean) => void;
}) {
  const styles = useThemedStyles(alertStyles);
  const insets = useModalInsets(spacingTokens.xxl);
  const { height, fontScale } = useWindowDimensions();
  const heading = useRef<Text>(null);
  const focusHeading = useCallback(() => {
    if (heading.current) {
      AccessibilityInfo.sendAccessibilityEvent?.(heading.current, "focus");
    }
  }, []);
  const dismiss = () => onResolve(false);

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      visible
      transparent
      animationType="fade"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      onShow={focusHeading}
      onRequestClose={dismiss}
    >
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={dismiss}
        style={[
          styles.scrim,
          {
            paddingTop: Math.max(insets.top, spacingTokens.lg),
            paddingBottom: Math.max(insets.bottom, spacingTokens.lg),
          },
          insets.sidePadding ?? {
            paddingLeft: Math.max(insets.left, spacingTokens.xxl),
            paddingRight: Math.max(insets.right, spacingTokens.xxl),
          },
        ]}
      >
        <View
          style={[
            styles.card,
            { maxHeight: getScrollableAlertMaxHeight(height, fontScale) },
            Platform.OS === "ios" && { flexShrink: 1 },
          ]}
        >
          <Text ref={heading} accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          {message ? <Text style={styles.summary}>{message}</Text> : null}
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.details}
            showsVerticalScrollIndicator
          >
            {details.split("\n").map((line, index) => (
              <Text key={index} style={styles.detail}>
                {line}
              </Text>
            ))}
          </ScrollView>
          <StyledPressable
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.button,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={() => onResolve(true)}
          >
            <Text style={styles.buttonLabel}>{confirmLabel}</Text>
          </StyledPressable>
        </View>
      </View>
    </Modal>
  );
}

const alertStyles = createThemedStyles(({ colors, shadows }) => ({
  scrim: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.42),
  },
  card: {
    width: "100%",
    maxWidth: 360,
    borderRadius: radiusTokens.xxl,
    borderColor: colors.border.default,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacingTokens.xl,
    backgroundColor: colors.surface.card,
    ...shadows.card,
  },
  title: {
    fontSize: 19,
    fontWeight: "700",
    color: colors.text.primary,
    textAlign: "auto",
  },
  summary: {
    marginTop: spacingTokens.xs,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text.secondary,
    textAlign: "auto",
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
    marginVertical: spacingTokens.md,
  },
  details: {
    rowGap: spacingTokens.sm,
    paddingEnd: spacingTokens.sm,
  },
  detail: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.text.secondary,
    textAlign: "auto",
  },
  button: {
    minHeight: 44,
    paddingHorizontal: spacingTokens.md,
    paddingVertical: spacingTokens.sm,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.action.secondaryBg,
    borderRadius: radiusTokens["2xl"],
  },
  buttonPressed: {
    backgroundColor: colors.action.secondaryBgPressed,
  },
  buttonLabel: {
    color: colors.action.secondaryFg,
    fontSize: 16,
    fontWeight: "600",
  },
}));
