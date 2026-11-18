import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";
import { NativeDialogWithDetails } from "./NativeDialogWithDetails.ios";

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
    BottomSheet: ({ isPresented, onDismiss, children }: any) => {
      const previous = React.useRef(isPresented);
      React.useEffect(() => {
        if (previous.current && !isPresented) onDismiss();
        previous.current = isPresented;
      }, [isPresented, onDismiss]);
      return isPresented ? (
        <View testID="system-data-sheet">{children}</View>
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
