import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  BottomSheetModal,
  BottomSheetScrollView,
  BottomSheetView,
  type BottomSheetBackdropProps,
} from "@gorhom/bottom-sheet";

type BottomSheetSnapPoint = string | number;

interface AppBottomSheetModalProps {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  snapPoints?: BottomSheetSnapPoint[];
  testID?: string;
  backdropTestID?: string;
  handleTestID?: string;
  handleIndicatorTestID?: string;
  backgroundStyle?: StyleProp<ViewStyle>;
  handleStyle?: StyleProp<ViewStyle>;
  handleIndicatorStyle?: StyleProp<ViewStyle>;
  bottomInset?: number;
  topInset?: number;
  maxDynamicContentSize?: number;
  enableDynamicSizing?: boolean;
}

const DEFAULT_SNAP_POINTS: BottomSheetSnapPoint[] = ["76%"];

export function AppBottomSheetModal({
  visible,
  onClose,
  children,
  snapPoints,
  testID,
  backdropTestID,
  handleTestID,
  handleIndicatorTestID,
  backgroundStyle,
  handleStyle,
  handleIndicatorStyle,
  bottomInset,
  topInset,
  maxDynamicContentSize,
  enableDynamicSizing,
}: AppBottomSheetModalProps) {
  const sheetRef = useRef<React.ComponentRef<typeof BottomSheetModal>>(null);
  const resolvedSnapPoints = useMemo(
    () => snapPoints ?? DEFAULT_SNAP_POINTS,
    [snapPoints],
  );

  useEffect(() => {
    if (!visible) return;

    const present = () => sheetRef.current?.present();
    if (typeof requestAnimationFrame === "function") {
      const frameId = requestAnimationFrame(present);
      return () => cancelAnimationFrame(frameId);
    }

    present();
  }, [visible]);

  const renderBackdrop = useCallback(
    ({ style }: BottomSheetBackdropProps) => (
      <Pressable
        testID={backdropTestID}
        accessible={false}
        onPress={onClose}
        style={[style, styles.backdrop]}
      />
    ),
    [backdropTestID, onClose],
  );

  const renderHandle = useCallback(
    () => (
      <View testID={handleTestID} style={[styles.handleArea, handleStyle]}>
        <View
          testID={handleIndicatorTestID}
          style={[styles.handleIndicator, handleIndicatorStyle]}
        />
      </View>
    ),
    [handleIndicatorStyle, handleIndicatorTestID, handleStyle, handleTestID],
  );

  if (!visible) {
    return null;
  }

  return (
    <View testID={testID} pointerEvents="box-none">
      <BottomSheetModal
        ref={sheetRef}
        index={0}
        snapPoints={resolvedSnapPoints}
        enablePanDownToClose={true}
        enableDynamicSizing={enableDynamicSizing ?? false}
        bottomInset={bottomInset}
        topInset={topInset}
        maxDynamicContentSize={maxDynamicContentSize}
        keyboardBehavior="interactive"
        keyboardBlurBehavior="restore"
        style={styles.container}
        backgroundStyle={[styles.background, backgroundStyle]}
        handleComponent={renderHandle}
        backdropComponent={renderBackdrop}
        onDismiss={onClose}
      >
        {children}
      </BottomSheetModal>
    </View>
  );
}

export { BottomSheetScrollView, BottomSheetView };

const styles = StyleSheet.create({
  container: {
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: -4 },
    elevation: 24,
  },
  backdrop: {
    backgroundColor: "rgba(15, 23, 42, 0.28)",
  },
  background: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
  },
  handleArea: {
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 12,
  },
  handleIndicator: {
    width: 42,
    height: 4,
    borderRadius: 999,
    backgroundColor: "#9ca3af",
  },
});

export type { AppBottomSheetModalProps };
