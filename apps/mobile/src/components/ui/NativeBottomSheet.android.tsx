import { useRef } from "react";
import { Host } from "@expo/ui";
import BottomSheet from "@expo/ui/community/bottom-sheet";
import { ModalBottomSheet, RNHostView } from "@expo/ui/jetpack-compose";
import { useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { NativeBottomSheetProps } from "./NativeBottomSheet.types";
import { useNativePresentation } from "./nativePresentation";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";

// Material3 reserves 48 points for its default drag-handle slot outside RNHostView.
const NATIVE_HANDLE_HEIGHT = 48;

const resolveContentHeight = (
  point: string | number,
  windowHeight: number,
  maximumHeight: number,
) => {
  const requestedHeight =
    typeof point === "number"
      ? point
      : point.endsWith("%")
        ? windowHeight * (Number.parseFloat(point) / 100)
        : Number.parseFloat(point);
  const fallbackHeight = windowHeight * 0.65;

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
  androidDragFromHandleOnly = false,
  maxDynamicHeightRatio,
  showDragIndicator = true,
  backgroundColor,
  testID,
}: NativeBottomSheetProps) {
  useNativePresentation(visible);
  const { colors } = useMobileTheme();
  const resolvedBackgroundColor = backgroundColor ?? colors.surface.card;
  const themedStyles = useThemedStyles(styles);
  const { height: windowHeight, width } = useWindowDimensions();
  const handleStartY = useRef(0);
  const insets = useSafeAreaInsets();
  const availableContentHeight = Math.max(
    0,
    windowHeight -
      insets.top -
      insets.bottom -
      (showDragIndicator ? NATIVE_HANDLE_HEIGHT : 0),
  );
  const maximumContentHeight = Math.min(
    availableContentHeight,
    windowHeight * Math.min(Math.max(maxDynamicHeightRatio ?? 0.94, 0.4), 0.94),
  );
  const maxIndex = Math.max(0, (snapPoints?.length ?? 1) - 1);
  const openIndex = Math.min(Math.max(initialIndex, 0), maxIndex);
  const requestedPoint = snapPoints?.[openIndex];

  // Explicit Android detents can leave Expo UI's hosted RN tree at zero height.
  // A concrete fit-to-content height keeps the Material sheet and its RN content visible.
  const content = (
    <View
      style={[
        themedStyles.content,
        requestedPoint == null
          ? { maxHeight: maximumContentHeight }
          : {
              height: resolveContentHeight(
                requestedPoint,
                windowHeight,
                maximumContentHeight,
              ),
            },
      ]}
      testID={testID}
    >
      {children}
    </View>
  );
  if (androidDragFromHandleOnly) {
    // The community adapter ties swipe, scrim and Back to one flag. Configure
    // Material directly so it can't cancel a child's drag before JS receives it.
    return visible ? (
      <Host style={{ position: "absolute", width }} pointerEvents="none">
        <ModalBottomSheet
          onDismissRequest={onDismiss}
          skipPartiallyExpanded
          sheetGesturesEnabled={false}
          showDragHandle={false}
          containerColor={resolvedBackgroundColor}
          properties={{
            shouldDismissOnBackPress: dismissible,
            shouldDismissOnClickOutside: dismissible,
          }}
        >
          <RNHostView matchContents>
            <View style={{ width }}>
              {showDragIndicator && (
                <View
                  style={themedStyles.handleArea}
                  onStartShouldSetResponder={() => dismissible}
                  onResponderGrant={({ nativeEvent }) => {
                    handleStartY.current = nativeEvent.pageY;
                  }}
                  onResponderRelease={({ nativeEvent }) => {
                    if (nativeEvent.pageY - handleStartY.current > 24)
                      onDismiss();
                  }}
                >
                  <View style={themedStyles.handle} />
                </View>
              )}
              {content}
            </View>
          </RNHostView>
        </ModalBottomSheet>
      </Host>
    ) : null;
  }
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
      {content}
    </BottomSheet>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  background: {
    backgroundColor: colors.surface.card,
  },
  handleArea: {
    height: NATIVE_HANDLE_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border.strong,
  },
  content: {
    width: "100%",
  },
}));
