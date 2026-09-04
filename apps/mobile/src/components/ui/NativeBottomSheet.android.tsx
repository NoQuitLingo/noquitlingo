import BottomSheet from "@expo/ui/community/bottom-sheet";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import type { NativeBottomSheetProps } from "./NativeBottomSheet.types";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

const resolveContentHeight = (point: string | number, windowHeight: number) => {
  const requestedHeight =
    typeof point === "number"
      ? point
      : point.endsWith("%")
        ? windowHeight * (Number.parseFloat(point) / 100)
        : Number.parseFloat(point);
  const fallbackHeight = windowHeight * 0.65;
  const maximumHeight = Math.max(120, windowHeight * 0.94);

  return Math.min(
    Math.max(
      Number.isFinite(requestedHeight) ? requestedHeight : fallbackHeight,
      120,
    ),
    maximumHeight,
  );
};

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
  const requestedPoint = snapPoints?.[openIndex];

  // Explicit Android detents can leave Expo UI's hosted RN tree at zero height.
  // A concrete fit-to-content height keeps the Material sheet and its RN content visible.
  return (
    <BottomSheet
      index={visible ? 0 : -1}
      enableDynamicSizing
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
          requestedPoint == null
            ? maximumContentHeight == null
              ? null
              : { maxHeight: maximumContentHeight }
            : { height: resolveContentHeight(requestedPoint, windowHeight) },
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
}));
