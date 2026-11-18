import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Dimensions, StyleSheet, Text } from "react-native";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 32, bottom: 24, left: 0, right: 0 }),
}));

import { NativeBottomSheet as AndroidBottomSheet } from "./NativeBottomSheet.android";
import { colorTokensByTheme } from "../../styles/tokens";

jest.mock("@expo/ui/community/bottom-sheet", () => {
  const { Pressable, View } = jest.requireActual("react-native");
  const BottomSheet = ({
    backgroundStyle,
    children,
    enablePanDownToClose,
    index,
    onClose,
  }: any) =>
    index >= 0 ? (
      <View style={backgroundStyle} testID="native-sheet">
        {children}
        <Pressable
          disabled={!enablePanDownToClose}
          onPress={onClose}
          testID="native-sheet-dismiss"
        />
      </View>
    ) : null;
  return {
    __esModule: true,
    default: BottomSheet,
    BottomSheetView: View,
  };
});

import { NativeBottomSheet } from "./NativeBottomSheet";

describe("NativeBottomSheet fallback", () => {
  it("reserves room for Android system insets and the native drag handle at full height", () => {
    render(
      <AndroidBottomSheet
        visible
        onDismiss={jest.fn()}
        snapPoints={["65%", "100%"]}
        initialIndex={1}
        testID="full-sheet"
      >
        <Text>Playlist content</Text>
      </AndroidBottomSheet>,
    );
    const contentHeight = StyleSheet.flatten(
      screen.getByTestId("full-sheet").props.style,
    ).height;
    expect(Number(contentHeight) + 48 + 32 + 24).toBeLessThanOrEqual(
      Dimensions.get("window").height,
    );
  });
  it("renders content and forwards native dismissal", () => {
    const onDismiss = jest.fn();
    render(
      <NativeBottomSheet onDismiss={onDismiss} testID="sheet" visible>
        <Text>Sheet content</Text>
      </NativeBottomSheet>,
    );

    expect(screen.getByText("Sheet content")).toBeTruthy();
    fireEvent.press(screen.getByTestId("native-sheet-dismiss"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("keeps a non-dismissible sheet open", () => {
    const onDismiss = jest.fn();
    render(
      <NativeBottomSheet dismissible={false} onDismiss={onDismiss} visible>
        <Text>Working</Text>
      </NativeBottomSheet>,
    );

    fireEvent.press(screen.getByTestId("native-sheet-dismiss"));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("forwards a custom container color to the native handle surface", () => {
    render(
      <NativeBottomSheet
        backgroundColor={colorTokensByTheme.light.surface.raised}
        onDismiss={jest.fn()}
        visible
      >
        <Text>White sheet</Text>
      </NativeBottomSheet>,
    );

    expect(
      StyleSheet.flatten(screen.getByTestId("native-sheet").props.style),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.raised,
    });
  });

  it("caps dynamically sized sheets below the full viewport", () => {
    render(
      <NativeBottomSheet
        maxDynamicHeightRatio={0.82}
        onDismiss={jest.fn()}
        testID="capped-sheet-content"
        visible
      >
        <Text>Bounded content</Text>
      </NativeBottomSheet>,
    );

    expect(
      StyleSheet.flatten(screen.getByTestId("capped-sheet-content").props.style)
        .maxHeight,
    ).toBeCloseTo(Dimensions.get("window").height * 0.82);
  });
});
