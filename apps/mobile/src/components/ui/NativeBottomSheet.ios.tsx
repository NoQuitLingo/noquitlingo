import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui";
import {
  ignoreSafeArea,
  presentationBackground,
  presentationDetents,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers";
import { Platform, View } from "react-native";

import { useMobileWindowFrame } from "../../lib/mobileWindowInsets";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { NativeBottomSheet as StandardSheet } from "./NativeBottomSheet.platform";
import type { NativeBottomSheetProps } from "./NativeBottomSheet.types";
import { useNativePresentation } from "./nativePresentation";

export function NativeBottomSheet(props: NativeBottomSheetProps) {
  useNativePresentation(props.visible);
  const point = props.snapPoints?.[0];
  if (
    props.iosRequestClose &&
    props.snapPoints?.length === 1 &&
    typeof point === "number" &&
    point > 1
  ) {
    return (
      <FixedSheet
        {...props}
        height={point}
        onRequestClose={props.iosRequestClose}
      />
    );
  }
  return <StandardSheet {...props} />;
}

// The community adapter insets the entire RN host, including backgrounds.
// Keep the same SwiftUI hierarchy across display transfers: changing the
// modifier stack can detach the hosted view's touch handler. Fixed sheets
// protect their interactive rows while their backgrounds remain full bleed.
function FixedSheet({
  height,
  onRequestClose,
  visible,
  onDismiss,
  children,
  testID,
}: NativeBottomSheetProps & { height: number; onRequestClose: () => void }) {
  const { width } = useMobileWindowFrame();
  const { colors } = useMobileTheme();
  return (
    <Host style={{ position: "absolute", width }} pointerEvents="none">
      <BottomSheet
        isPresented={visible}
        onIsPresentedChange={(open) => {
          if (!open) onRequestClose();
        }}
        onDismiss={onDismiss}
      >
        <Group
          modifiers={[
            ...(Platform.OS === "ios" && !Platform.isPad
              ? [ignoreSafeArea({ regions: "container", edges: "horizontal" })]
              : []),
            presentationDetents([{ height }]),
            presentationDragIndicator("visible"),
            presentationBackground(colors.surface.card),
          ]}
        >
          <RNHostView>
            <View
              style={{ flexGrow: 1, height: 0, paddingTop: 16 }}
              testID={testID}
            >
              {children}
            </View>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}
