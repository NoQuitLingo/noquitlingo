import {
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import { rgbaToken } from "../../styles/tokens";
import { modalSupportedOrientations, useModalInsets } from "./modalLayout";
import type { NativeBottomSheetProps } from "./NativeBottomSheet.types";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

export function NativeBottomSheet({
  visible,
  onDismiss,
  children,
  snapPoints,
  dismissible = true,
  maxDynamicHeightRatio,
  showDragIndicator = true,
  backgroundColor,
  testID,
  backdropTestID,
}: NativeBottomSheetProps) {
  const { colors } = useMobileTheme();
  const resolvedBackgroundColor = backgroundColor ?? colors.surface.card;
  const themedStyles = useThemedStyles(styles);
  const { height: windowHeight } = useWindowDimensions();
  const insets = useModalInsets();
  const requestsFullHeight = snapPoints?.some(
    (point) => point === "100%" || point === 1,
  );
  const maxHeight =
    maxDynamicHeightRatio == null
      ? undefined
      : windowHeight * Math.min(Math.max(maxDynamicHeightRatio, 0.4), 0.94);

  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      animationType="none"
      onRequestClose={dismissible ? onDismiss : undefined}
      transparent
      visible={visible}
    >
      <View accessibilityViewIsModal style={themedStyles.root}>
        <Pressable
          accessibilityLabel={dismissible ? "Close sheet" : undefined}
          accessibilityRole={dismissible ? "button" : undefined}
          disabled={!dismissible}
          onPress={dismissible ? onDismiss : undefined}
          style={themedStyles.backdrop}
          testID={backdropTestID}
        />
        <View
          style={[
            themedStyles.sheet,
            insets.sidePadding,
            { backgroundColor: resolvedBackgroundColor },
            maxHeight == null ? null : { maxHeight },
            requestsFullHeight ? themedStyles.fullSheet : null,
          ]}
          testID={testID}
        >
          {showDragIndicator ? (
            <View style={themedStyles.handleArea}>
              <View style={themedStyles.handle} />
            </View>
          ) : null}
          {children}
        </View>
      </View>
    </Modal>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.58),
  },
  sheet: {
    borderColor: colors.border.default,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    maxHeight: "85%",
    minHeight: 120,
    overflow: "hidden",
  },
  fullSheet: {
    height: "94%",
    maxHeight: "94%",
  },
  handleArea: {
    alignItems: "center",
    minHeight: 24,
    paddingTop: 8,
  },
  handle: {
    backgroundColor: colors.border.strong,
    borderRadius: 999,
    height: 4,
    width: 38,
  },
}));
