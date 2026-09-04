import BottomSheet from "@expo/ui/community/bottom-sheet";
import { StyleSheet, useWindowDimensions, View } from "react-native";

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
  initialIndex = 0,
  dismissible = true,
  maxDynamicHeightRatio,
  showDragIndicator = true,
  backgroundColor,
  testID,
}: NativeBottomSheetProps) {
  const { colors } = useMobileTheme();
  const resolvedBackgroundColor = backgroundColor ?? colors.surface.card;
  const themedStyles = useThemedStyles(styles);
  const { height: windowHeight } = useWindowDimensions();
  const maximumContentHeight =
    maxDynamicHeightRatio == null
      ? undefined
      : windowHeight * Math.min(Math.max(maxDynamicHeightRatio, 0.4), 0.94);
  const maxIndex = Math.max(0, (snapPoints?.length ?? 1) - 1);
  const openIndex = Math.min(Math.max(initialIndex, 0), maxIndex);

  return (
    <BottomSheet
      index={visible ? openIndex : -1}
      snapPoints={snapPoints}
      enableDynamicSizing={!snapPoints}
      enablePanDownToClose={dismissible}
      handleComponent={showDragIndicator ? undefined : null}
      backgroundStyle={[
        themedStyles.background,
        { backgroundColor: resolvedBackgroundColor },
      ]}
      onClose={onDismiss}
    >
      <View
        style={[
          themedStyles.content,
          snapPoints
            ? themedStyles.fixedContent
            : maximumContentHeight == null
              ? null
              : { maxHeight: maximumContentHeight },
        ]}
        testID={testID}
      >
        {children}
      </View>
    </BottomSheet>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  background: {
    backgroundColor: colors.surface.card,
  },
  content: {
    width: "100%",
  },
  fixedContent: {
    flex: 1,
  },
}));
