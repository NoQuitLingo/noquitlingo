import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import {
  Button as MaterialButton,
  FilledTonalButton,
  ModalBottomSheet,
  TextButton,
} from "@expo/ui/jetpack-compose";
import {
  BottomSheet,
  Button as SwiftButton,
  ProgressView,
} from "@expo/ui/swift-ui";
import { interactiveDismissDisabled } from "@expo/ui/swift-ui/modifiers";

import { getMobileTheme } from "../../theme/mobileTheme";
import { MobileThemeContext } from "../../theme/mobileThemeContext";
import { CachedCoverImage } from "../CachedCoverImage";
import { ConfirmationSheet as AndroidSheet } from "./ConfirmationSheet.android";
import { ConfirmationSheet as IOSSheet } from "./ConfirmationSheet.ios";

// The native Material palette provider is not available in Jest.
jest.mock("@expo/ui/jetpack-compose", () => ({
  ...jest.requireActual("@expo/ui/jetpack-compose"),
  Host: jest.requireActual("react-native").View,
}));
jest.mock("../CachedCoverImage", () => ({ CachedCoverImage: () => null }));

const removal = () => ({
  title: "Remove from your library?",
  destructive: true,
  cancelLabel: "Cancel",
  confirmLabel: "Remove",
  onConfirm: jest.fn(),
  onCancel: jest.fn(),
});

// Expo's Jest views do not expose native accessibility nodes. Exercise the
// actual JS adapters at the boundary where they hand control to each sheet.
it("keeps a SwiftUI removal pending through dismissal and restores the actions for retry", () => {
  const props = removal();
  const view = render(<IOSSheet {...props} busy confirmLabel="Removing…" />);
  const dismiss = () =>
    screen.UNSAFE_getByType(BottomSheet).props.onIsPresentedChange(false);
  expect(screen.UNSAFE_getByType(ProgressView)).toBeTruthy();
  expect(screen.getByTestId("confirmation").props.modifiers).toContainEqual(
    interactiveDismissDisabled(true),
  );
  dismiss();
  screen.UNSAFE_getByType(SwiftButton).props.onPress();
  expect(props.onCancel).not.toHaveBeenCalled();

  view.rerender(<IOSSheet {...props} failure="Try again" />);
  expect(screen.getByTestId("confirmation").props.modifiers).toContainEqual(
    interactiveDismissDisabled(false),
  );
  const [, retry] = screen.UNSAFE_getAllByType(SwiftButton);
  expect(retry.props.role).toBe("destructive");
  retry.props.onPress();
  expect(props.onConfirm).toHaveBeenCalledTimes(1);
  dismiss();
  expect(props.onCancel).toHaveBeenCalledTimes(1);
});

it("locks Material gestures, system dismissal and both actions only while pending", () => {
  const props = removal();
  const view = render(<AndroidSheet {...props} busy />);
  const sheet = () => screen.UNSAFE_getByType(ModalBottomSheet).props;
  expect(sheet()).toMatchObject({
    sheetGesturesEnabled: false,
    properties: {
      shouldDismissOnBackPress: false,
      shouldDismissOnClickOutside: false,
    },
  });
  sheet().onDismissRequest();
  for (const button of screen.UNSAFE_getAllByType(TextButton)) {
    expect(button.props.enabled).toBe(false);
    button.props.onClick();
  }
  expect(props.onCancel).not.toHaveBeenCalled();
  expect(props.onConfirm).not.toHaveBeenCalled();

  view.rerender(<AndroidSheet {...props} />);
  sheet().onDismissRequest();
  expect(props.onCancel).toHaveBeenCalledTimes(1);
});

it.each(["light", "dark"] as const)(
  "uses the %s product palette and falls back to compact actions when artwork fails",
  (id) => {
    const theme = getMobileTheme(id);
    const { action, status, surface, text } = theme.colors;
    const props = removal();
    render(
      <MobileThemeContext.Provider value={theme}>
        <AndroidSheet {...props} cover={{ uri: "file:///cover.jpg" }} />
      </MobileThemeContext.Provider>,
    );
    expect(screen.UNSAFE_getByType(ModalBottomSheet).props).toMatchObject({
      containerColor: surface.card,
      contentColor: text.primary,
    });
    expect(
      screen.UNSAFE_getByType(FilledTonalButton).props.colors,
    ).toMatchObject({
      containerColor: action.secondaryBg,
      contentColor: action.secondaryFg,
    });
    expect(screen.UNSAFE_getByType(MaterialButton).props.colors).toMatchObject({
      containerColor: action.destructiveBgHover,
      contentColor: action.destructiveFg,
    });

    act(() => screen.UNSAFE_getByType(CachedCoverImage).props.onUnavailable());
    expect(screen.UNSAFE_queryByType(CachedCoverImage)).toBeNull();
    const [cancel, confirm] = screen.UNSAFE_getAllByType(TextButton);
    expect(cancel.props.colors.contentColor).toBe(action.ghostFg);
    expect(confirm.props.colors.contentColor).toBe(status.error);
    confirm.props.onClick();
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
  },
);
