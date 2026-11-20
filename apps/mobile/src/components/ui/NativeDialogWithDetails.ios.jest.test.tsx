import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Modal } from "react-native";
import { withTiming } from "react-native-reanimated";
import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";
import { NativeDialogWithDetails } from "./NativeDialogWithDetails.ios";

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("react-native-safe-area-context", () =>
  require("../../test/reactNativeSafeAreaContextMock"),
);
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  withTiming: jest.fn((value) => value),
}));
jest.mock("@expo/ui/swift-ui", () => {
  const React = require("react");
  const { View, Text, Pressable, ScrollView } = require("react-native");
  const Slot = ({ children }: any) => <>{children}</>;
  const Alert = ({ isPresented, children, onIsPresentedChange }: any) =>
    isPresented ? (
      <View testID="system-alert" onIsPresentedChange={onIsPresentedChange}>
        {children}
      </View>
    ) : null;
  Alert.Trigger = Slot;
  Alert.Message = Slot;
  Alert.Actions = Slot;
  return {
    Host: View,
    Group: Slot,
    VStack: View,
    HStack: View,
    Spacer: View,
    Text,
    ScrollView,
    RNHostView: View,
    Alert,
    Button: ({ label, onPress }: any) => (
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
      >
        <Text>{label}</Text>
      </View>
    ),
    BottomSheet: ({
      isPresented,
      onIsPresentedChange,
      onDismiss,
      children,
    }: any) => {
      const previous = React.useRef(isPresented);
      React.useEffect(() => {
        if (previous.current && !isPresented) onDismiss();
        previous.current = isPresented;
      }, [isPresented, onDismiss]);
      return isPresented ? (
        <View
          testID="system-data-sheet"
          onIsPresentedChange={onIsPresentedChange}
        >
          {children}
        </View>
      ) : null;
    },
    DisclosureGroup: ({
      label,
      children,
      isExpanded,
      onIsExpandedChange,
    }: any) => (
      <View>
        <Pressable
          accessibilityRole="button"
          onPress={() => onIsExpandedChange(!isExpanded)}
        >
          <Text>{label}</Text>
        </Pressable>
        {isExpanded ? children : null}
      </View>
    ),
  };
});
jest.mock("@expo/ui/swift-ui/modifiers", () => ({
  accessibilityAddTraits: jest.fn(),
  font: jest.fn(),
  padding: jest.fn(),
  presentationDetents: jest.fn(),
  presentationDragIndicator: jest.fn(),
}));

function props(): NativeDialogRendererProps {
  return {
    request: {
      id: 1,
      kind: "confirm",
      title: "Help improve LumoraLingo",
      message: "You can turn this off anytime in Settings.",
      confirmLabel: "Allow",
      cancelLabel: "Not now",
      role: "default",
      iosDetails: {
        actionLabel: "See data",
        title: "Example usage event",
        description: "Example values, not your data.",
        contentLabel: "Example data",
        content: '{"event":"reading_opened"}',
        closeLabel: "Done",
      },
    },
    visible: true,
    onResolve: jest.fn(),
  };
}

function alertProps(): NativeDialogRendererProps {
  return {
    visible: true,
    onResolve: jest.fn(),
    request: {
      id: 2,
      kind: "alert",
      role: "default",
      title: "Import subscriptions",
      message: "1 imported, 3 failed.",
      scrollableDetails: {
        actionLabel: "View failure details",
        title: "Subscription import results",
        content: "First show · Feed not found\nLast show · Import failed",
      },
    },
  };
}

it.each(["Close", "swipe"])(
  "resolves the alert after its detail panel dismisses with %s",
  (dismissal) => {
    jest.mocked(withTiming).mockClear();
    const p = alertProps();
    render(<NativeDialogWithDetails {...p} />);

    expect(screen.getByText("1 imported, 3 failed.")).toBeVisible();
    expect(screen.queryByText("Last show · Import failed")).toBeNull();
    const openDetails = screen.getByRole("button", {
      name: "View failure details",
    }).props.onPress;
    act(() => {
      fireEvent(screen.getByTestId("system-alert"), "isPresentedChange", false);
      openDetails();
    });

    expect(screen.queryByTestId("system-alert")).toBeNull();
    expect(screen.getByText("Last show · Import failed")).toBeVisible();
    expect(p.onResolve).not.toHaveBeenCalled();
    if (dismissal === "Close") {
      fireEvent.press(screen.getByRole("button", { name: "Close" }));
    } else {
      const { gesture } = screen.getByTestId(
        "native-alert-details-drag-area",
      ).props;
      act(() => gesture.__handlers.onEnd({ translationY: 120, velocityY: 0 }));
    }
    expect(p.onResolve).not.toHaveBeenCalled();
    const modal = screen.UNSAFE_getByType(Modal);
    const didDismiss = modal.props.onDismiss;
    expect(modal.props.visible).toBe(true);
    const finishExit = jest
      .mocked(withTiming)
      .mock.calls.findLast((call) => call[2])?.[2];
    expect(finishExit).toBeDefined();
    act(() => finishExit?.(true));
    expect(screen.UNSAFE_getByType(Modal).props.visible).toBe(false);
    expect(p.onResolve).not.toHaveBeenCalled();
    act(() => didDismiss());
    expect(screen.queryByTestId("system-alert")).toBeNull();
    expect(p.onResolve).toHaveBeenCalledTimes(1);
    expect(p.onResolve).toHaveBeenCalledWith(true);
  },
);

it("acknowledges the import without opening the details sheet", () => {
  const p = alertProps();
  render(<NativeDialogWithDetails {...p} />);
  fireEvent.press(screen.getByRole("button", { name: "OK" }));
  expect(screen.queryByTestId("native-alert-details-modal")).toBeNull();
  expect(p.onResolve).toHaveBeenCalledWith(true);
});

it("keeps the confirmation pending while the native data sheet is read", async () => {
  const p = props();
  render(<NativeDialogWithDetails {...p} />);
  const openData = screen.getByRole("button", { name: "See data" }).props
    .onPress;
  act(() => {
    // Native alert dismissal can arrive before its action callback.
    fireEvent(screen.getByTestId("system-alert"), "isPresentedChange", false);
    openData();
  });
  expect(screen.getByTestId("system-data-sheet")).toBeTruthy();
  expect(p.onResolve).not.toHaveBeenCalled();
  expect(screen.getByText('{"event":"reading_opened"}')).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Example data" }));
  expect(screen.queryByText('{"event":"reading_opened"}')).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await screen.findByTestId("system-alert");
  expect(p.onResolve).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Allow" }));
  expect(p.onResolve).toHaveBeenCalledWith(true);
});

it("declines only from the explicit cancel action", () => {
  const p = props();
  render(<NativeDialogWithDetails {...p} />);
  fireEvent.press(screen.getByRole("button", { name: "Not now" }));
  expect(p.onResolve).toHaveBeenCalledWith(false);
});

it("withdraws open details and ignores a late native action", () => {
  const p = props();
  const view = render(<NativeDialogWithDetails {...p} />);
  const lateAllow = screen.getByRole("button", { name: "Allow" }).props.onPress;
  fireEvent.press(screen.getByRole("button", { name: "See data" }));
  view.rerender(<NativeDialogWithDetails {...p} visible={false} />);
  expect(screen.queryByTestId("system-data-sheet")).toBeNull();
  act(() => lateAllow());
  expect(p.onResolve).not.toHaveBeenCalled();
});
