import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Image } from "expo-image";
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
import { interactiveDismissDisabled, tint } from "@expo/ui/swift-ui/modifiers";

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
jest.mock("../../hooks/useMobileCachedImage", () => ({
  useMobileCachedImage: jest.fn(),
}));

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
  expect(retry.props.modifiers).toContainEqual(
    tint(getMobileTheme("light").colors.action.destructiveBgHover),
  );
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
  for (const button of [
    screen.UNSAFE_getByType(FilledTonalButton),
    screen.UNSAFE_getByType(MaterialButton),
  ]) {
    expect(button.props.enabled).toBe(false);
    button.props.onClick();
  }
  expect(props.onCancel).not.toHaveBeenCalled();
  expect(props.onConfirm).not.toHaveBeenCalled();

  view.rerender(<AndroidSheet {...props} />);
  sheet().onDismissRequest();
  expect(props.onCancel).toHaveBeenCalledTimes(1);
});

it("advances once per failed native image, then keeps the same decision in compact mode", () => {
  const props = removal();
  render(
    <AndroidSheet
      {...props}
      cover={{
        uri: "file:///first.jpg",
        headers: { Authorization: "private" },
      }}
      coverFallbackUris={["file:///second.jpg", "file:///third.jpg"]}
    />,
  );
  const image = () => screen.UNSAFE_getByType(Image);
  const firstFailure = image().props.onError;
  expect(image().props.source.headers).toEqual({ Authorization: "private" });
  fireEvent(image(), "error");
  expect(image().props.source).toEqual({ uri: "file:///second.jpg" });
  act(() => firstFailure());
  expect(image().props.source.uri).toBe("file:///second.jpg");
  fireEvent(image(), "error");
  expect(image().props.source.uri).toBe("file:///third.jpg");
  fireEvent(image(), "error");
  expect(screen.UNSAFE_queryByType(Image)).toBeNull();
  const confirm = screen.UNSAFE_getByType(MaterialButton);
  expect(props.onCancel).not.toHaveBeenCalled();
  confirm.props.onClick();
  expect(props.onConfirm).toHaveBeenCalledTimes(1);
});

it("does not fall through to a publisher when the cache withdraws the cover", () => {
  render(
    <IOSSheet
      {...removal()}
      cover={{ uri: "file:///withdrawn.jpg" }}
      coverFallbackUris={["file:///other.jpg"]}
    />,
  );
  act(() => screen.UNSAFE_getByType(CachedCoverImage).props.onUnavailable());
  expect(screen.UNSAFE_queryByType(CachedCoverImage)).toBeNull();
});

it("keeps ordinary compact decisions on the primary and text actions", () => {
  const props = removal();
  render(<AndroidSheet {...props} destructive={false} />);
  screen.UNSAFE_getByType(TextButton).props.onClick();
  expect(props.onCancel).toHaveBeenCalledTimes(1);
  screen.UNSAFE_getByType(MaterialButton).props.onClick();
  expect(props.onConfirm).toHaveBeenCalledTimes(1);
});

it.each(["light", "dark"] as const)(
  "keeps the %s destructive action pair when artwork fails",
  (id) => {
    const theme = getMobileTheme(id);
    const { action, surface, text } = theme.colors;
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
    const expectPair = () => {
      expect(
        screen.UNSAFE_getByType(FilledTonalButton).props.colors,
      ).toMatchObject({
        containerColor: action.secondaryBg,
        contentColor: action.secondaryFg,
      });
      expect(
        screen.UNSAFE_getByType(MaterialButton).props.colors,
      ).toMatchObject({
        containerColor: action.destructiveBgHover,
        contentColor: action.destructiveFg,
      });
    };
    expectPair();
    act(() => screen.UNSAFE_getByType(CachedCoverImage).props.onUnavailable());
    expect(screen.UNSAFE_queryByType(CachedCoverImage)).toBeNull();
    expectPair();
  },
);
