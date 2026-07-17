import BottomSheet from "@expo/ui/community/bottom-sheet";
import { StyleSheet } from "react-native";

import { colorTokens } from "../../styles/tokens";
import type { NativeBottomSheetProps } from "./NativeBottomSheet.types";

export function NativeBottomSheet({
  visible,
  onDismiss,
  children,
  snapPoints,
  initialIndex = 0,
  dismissible = true,
  showDragIndicator = true,
  backgroundColor = colorTokens.surface.card,
}: NativeBottomSheetProps) {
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
      {children}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  background: {
    backgroundColor: colorTokens.surface.card,
  },
});
