import BottomSheet from "@expo/ui/community/bottom-sheet";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { colorTokens } from "../../styles/tokens";
import type { NativeBottomSheetProps } from "./NativeBottomSheet.types";

export function NativeBottomSheet({
  visible,
  onDismiss,
  children,
  snapPoints,
  initialIndex = 0,
  dismissible = true,
  maxDynamicHeightRatio,
  showDragIndicator = true,
  backgroundColor = colorTokens.surface.card,
  testID,
}: NativeBottomSheetProps) {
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
      backgroundStyle={[styles.background, { backgroundColor }]}
      onClose={onDismiss}
    >
      <View
        style={[
          styles.content,
          snapPoints
            ? styles.fixedContent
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

const styles = StyleSheet.create({
  background: {
    backgroundColor: colorTokens.surface.card,
  },
  content: {
    width: "100%",
  },
  fixedContent: {
    flex: 1,
  },
});
