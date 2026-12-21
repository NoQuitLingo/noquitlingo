import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { cssInterop, StyleSheet as NativeWindStyleSheet } from "nativewind";
import {
  fireEvent,
  render,
  screen,
  userEvent,
  waitFor,
} from "@testing-library/react-native";

import { IconButton } from "./IconButton";
import { StyledPressable } from "./StyledPressable";
import {
  SettingsActionButton,
  SettingsTextField,
} from "../../features/settings/ExpoSettingsControls";
import { HeaderBackButton } from "./HeaderBackButton";
import { LibraryCollectionFilter } from "../library/LibraryCollectionFilter";
import { ReadingReviewHighlightNavigation } from "../../features/reading/native/ReadingReviewHighlightNavigation";
import { MobileTabBarButton } from "../../navigation/MobileTabBarButton";
import { MobileThemeScope } from "../../theme/MobileThemeScope";
import { getMobileTheme } from "../../theme/mobileTheme";

jest.mock("lucide-react-native", () => ({
  ChevronDown: () => null,
  ChevronUp: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
}));

// NativeWind intentionally skips automatic native component registration in
// Jest. Register the production boundary so callback-style loss is observable.
beforeAll(() => {
  cssInterop(Pressable, { className: "style" });
  cssInterop(View, { className: "style" });
  cssInterop(Text, { className: "style" });
  const {
    cssToReactNativeRuntime,
  } = require("react-native-css-interop/css-to-rn");
  NativeWindStyleSheet.registerCompiled(
    cssToReactNativeRuntime(".caller-spacing { margin-right: 8px; }"),
  );
});

const touch = () => ({
  persist: () => undefined,
  currentTarget: { measure: () => undefined },
  nativeEvent: {
    pageX: 0,
    pageY: 0,
    locationX: 0,
    locationY: 0,
    timestamp: Date.now(),
    touches: [],
  },
});

for (const theme of ["light", "dark"] as const) {
  const mobileTheme = getMobileTheme(theme);
  const wrap = ({ children }: { children: React.ReactNode }) => (
    <MobileThemeScope theme={theme}>{children}</MobileThemeScope>
  );

  describe(`Neutral controls (${theme})`, () => {
    it("keeps primary foreground paired, uses explicit pressed paint, and invokes the action", async () => {
      const onPress = jest.fn();
      render(
        <SettingsActionButton
          label="Save"
          variant="primary"
          onPress={onPress}
        />,
        { wrapper: wrap },
      );
      const action = screen.getByRole("button", { name: "Save" });
      expect(action).toHaveStyle({
        backgroundColor: theme === "light" ? "#171717" : "#e5e5e5",
        minHeight: 44,
      });
      expect(screen.getByText("Save")).toHaveStyle({
        color: theme === "light" ? "#fafafa" : "#171717",
        fontWeight: "500",
      });
      fireEvent(action, "responderGrant", touch());
      expect(action).toHaveStyle({
        backgroundColor: mobileTheme.colors.action.primaryBgPressed,
      });
      const held = StyleSheet.flatten(action.props.style);
      expect(held.opacity).toBeUndefined();
      expect(held.transform).toBeUndefined();
      fireEvent(action, "responderRelease", touch());
      expect(onPress).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(action).toHaveStyle({
          backgroundColor: mobileTheme.colors.action.primaryBg,
        }),
      );
    });

    it.each([
      "Import file",
      "Refresh",
      "Clear",
      "导入文件",
      "Actualiser",
      "تحديث",
    ])("preserves icon/label row geometry through interop: %s", (label) => {
      render(
        <View style={{ width: 320 }}>
          <SettingsActionButton
            icon={
              <View testID="action-icon" style={{ height: 14, width: 14 }} />
            }
            label={label}
            onPress={jest.fn()}
          />
        </View>,
        { wrapper: wrap },
      );
      expect(screen.getByRole("button", { name: label })).toHaveStyle({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        minHeight: 44,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderWidth: 1,
      });
      expect(screen.getByText(label)).toHaveStyle({ marginStart: 8 });
      expect(screen.getByTestId("action-icon")).toHaveStyle({
        width: 14,
        height: 14,
      });
    });

    it.each([{ disabled: true }, { loading: true }])(
      "keeps unavailable actions inert: %o",
      async (state) => {
        const onPress = jest.fn();
        render(
          <SettingsActionButton
            label="Save"
            variant="primary"
            onPress={onPress}
            {...state}
          />,
          { wrapper: wrap },
        );
        const action = screen.getByRole("button", { name: "Save" });
        expect(action).toBeDisabled();
        fireEvent(action, "responderGrant", touch());
        expect(action).toHaveStyle({
          backgroundColor: mobileTheme.colors.action.primaryBg,
          opacity: 0.5,
        });
        await userEvent.setup().press(action);
        expect(onPress).not.toHaveBeenCalled();
      },
    );

    it("gives icon buttons a visible border and an expanded touch target", async () => {
      const onPress = jest.fn();
      render(
        <IconButton
          accessibilityLabel="Options"
          icon={<Text>+</Text>}
          onPress={onPress}
        />,
        { wrapper: wrap },
      );
      const action = screen.getByRole("button", { name: "Options" });
      expect(action).toHaveStyle({
        borderWidth: 1,
        height: 36,
        width: 36,
        borderColor: theme === "light" ? "#e5e5e5" : "rgba(255, 255, 255, 0.1)",
      });
      expect(action.props.hitSlop).toBe(4);
      fireEvent(action, "responderGrant", touch());
      expect(action).toHaveStyle({
        backgroundColor: mobileTheme.colors.surface.raisedHover,
      });
      fireEvent(action, "responderRelease", touch());
      expect(onPress).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(action).toHaveStyle({
          backgroundColor: mobileTheme.colors.surface.raised,
        }),
      );
    });

    it("exposes busy icon actions without allowing duplicate presses", async () => {
      const onPress = jest.fn();
      render(
        <IconButton
          accessibilityLabel="Subscribe"
          busy
          disabled
          icon={<Text>+</Text>}
          onPress={onPress}
        />,
        { wrapper: wrap },
      );
      const action = screen.getByRole("button", {
        name: "Subscribe",
        busy: true,
      });
      expect(action).toBeDisabled();
      await userEvent.setup().press(action);
      expect(onPress).not.toHaveBeenCalled();
    });

    it("keeps input alpha and focus visible without changing field geometry", () => {
      const onChangeText = jest.fn();
      render(
        <SettingsTextField
          label="Endpoint"
          value=""
          onChangeText={onChangeText}
        />,
        { wrapper: wrap },
      );
      const field = screen.getByLabelText("Endpoint");
      expect(field).toHaveStyle({
        backgroundColor: mobileTheme.colors.surface.subtle,
        borderColor: mobileTheme.colors.border.input,
        borderWidth: 1,
      });
      fireEvent(field, "focus");
      expect(field).toHaveStyle({
        borderColor: mobileTheme.colors.focus.ring,
        borderWidth: 1,
      });
      fireEvent.changeText(field, "example");
      expect(onChangeText).toHaveBeenCalledWith("example");
      fireEvent(field, "blur");
      expect(field).toHaveStyle({
        borderColor: mobileTheme.colors.border.input,
      });
    });

    it("uses a neutral back-button fill instead of fading its icon", async () => {
      const onPress = jest.fn();
      render(
        <HeaderBackButton accessibilityLabel="Go back" onPress={onPress} />,
        { wrapper: wrap },
      );
      const button = screen.getByRole("button", { name: "Go back" });
      fireEvent(button, "responderGrant", touch());
      expect(button).toHaveStyle({
        backgroundColor: mobileTheme.colors.action.ghostBgHover,
      });
      expect(StyleSheet.flatten(button.props.style).opacity).toBeUndefined();
      fireEvent(button, "responderRelease", touch());
      expect(onPress).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(button).toHaveStyle({ backgroundColor: "transparent" }),
      );
    });

    it("keeps a 44-point touch target on the compact Back button", () => {
      render(
        <HeaderBackButton
          compact
          accessibilityLabel="Go back"
          onPress={jest.fn()}
        />,
        { wrapper: wrap },
      );
      const button = screen.getByRole("button", { name: "Go back" });
      expect(button).toHaveStyle({ width: 32, height: 32 });
      expect(button.props.hitSlop).toBe(6);
    });

    it("preserves reading-review arrow geometry and disabled behavior through interop", async () => {
      const onJumpToSentence = jest.fn();
      render(
        <ReadingReviewHighlightNavigation
          previousTarget={null}
          nextTarget={3}
          onJumpToSentence={onJumpToSentence}
        />,
        { wrapper: wrap },
      );
      const previous = screen.getByTestId("reading-review-previous-highlight");
      const next = screen.getByTestId("reading-review-next-highlight");
      expect(previous).toBeDisabled();
      expect(previous).toHaveStyle({
        width: 44,
        height: 44,
        backgroundColor: mobileTheme.colors.surface.raised,
      });
      expect(StyleSheet.flatten(previous.props.style).opacity).toBeUndefined();
      expect(next).toHaveStyle({ width: 44, height: 44, borderWidth: 1 });
      await userEvent.setup().press(previous);
      expect(onJumpToSentence).not.toHaveBeenCalled();
      fireEvent(next, "responderGrant", touch());
      expect(next).toHaveStyle({
        backgroundColor: mobileTheme.colors.surface.card,
      });
      expect(StyleSheet.flatten(next.props.style).opacity).toBeUndefined();
      fireEvent(next, "responderRelease", touch());
      expect(onJumpToSentence).toHaveBeenCalledWith(3);
      await waitFor(() =>
        expect(next).toHaveStyle({
          backgroundColor: mobileTheme.colors.surface.raised,
        }),
      );
    });

    it("keeps collection borders visible before and after selection", async () => {
      function Collections() {
        const [selected, setSelected] = useState<string | null>(null);
        return (
          <LibraryCollectionFilter
            activeCollectionKey={selected}
            itemCount={10}
            onSelect={setSelected}
            options={[{ key: "graded", label: "Graded Readers", count: 10 }]}
            resetVersion={0}
          />
        );
      }
      render(<Collections />, { wrapper: wrap });
      const collection = screen.getByRole("button", { name: /Graded Readers/ });
      expect(collection).toHaveStyle({
        borderWidth: 1,
        minHeight: 44,
        flexDirection: "row",
        paddingHorizontal: 12,
        gap: 6,
        borderColor: mobileTheme.colors.border.default,
      });
      await userEvent.setup().press(collection);
      expect(collection).toBeSelected();
      expect(screen.getByRole("button", { name: /Graded Readers/ })).toBe(
        collection,
      );
      expect(collection).toHaveStyle({
        borderWidth: 1,
        backgroundColor: mobileTheme.colors.action.primaryBg,
      });
      expect(screen.getByText("Graded Readers")).toHaveStyle({
        color: mobileTheme.colors.action.primaryFg,
      });
      await userEvent
        .setup()
        .press(screen.getByRole("button", { name: /All collections/ }));
      expect(collection).not.toBeSelected();
      expect(collection).toHaveStyle({
        borderWidth: 1,
        borderColor: mobileTheme.colors.border.default,
      });
    });
  });
}

it("preserves caller spacing, refs, and press cancellation through NativeWind", async () => {
  const onPressIn = jest.fn();
  const onPressOut = jest.fn();
  const onPress = jest.fn();
  const ref = React.createRef<View>();
  render(
    <StyledPressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel="Styled action"
      className="caller-spacing"
      hitSlop={4}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      style={({ pressed }) => [
        { height: 44, borderWidth: 1 },
        { opacity: pressed ? 0.7 : 1 },
      ]}
    />,
  );
  const action = screen.getByRole("button", { name: "Styled action" });
  expect(ref.current).toEqual(
    expect.objectContaining({
      measure: expect.any(Function),
      props: expect.objectContaining({ accessibilityLabel: "Styled action" }),
    }),
  );
  expect(action.props.hitSlop).toBe(4);
  expect(action).toHaveStyle({
    height: 44,
    borderWidth: 1,
    marginRight: 8,
    opacity: 1,
  });
  fireEvent(action, "responderGrant", touch());
  expect(onPressIn).toHaveBeenCalledTimes(1);
  expect(action).toHaveStyle({ opacity: 0.7, marginRight: 8 });
  fireEvent(action, "responderTerminate", touch());
  await waitFor(() => expect(action).toHaveStyle({ opacity: 1 }));
  expect(onPressOut).toHaveBeenCalledTimes(1);
  expect(onPress).not.toHaveBeenCalled();
});

it("clears held feedback when disabled and does not restore stale feedback on re-enable", () => {
  const style = ({ pressed }: { pressed: boolean }) => ({
    opacity: pressed ? 0.7 : 1,
  });
  const control = (disabled: boolean) => (
    <StyledPressable
      testID="toggle-disabled"
      disabled={disabled}
      style={style}
    />
  );
  const { rerender } = render(control(false));
  const action = screen.getByTestId("toggle-disabled");
  fireEvent(action, "responderGrant", touch());
  expect(action).toHaveStyle({ opacity: 0.7 });
  rerender(control(true));
  expect(action).toBeDisabled();
  expect(action).toHaveStyle({ opacity: 1 });
  rerender(control(false));
  expect(action).toHaveStyle({ opacity: 1 });
});

it.each(["column", "row"] as const)(
  "centers %s native tab content and forwards selection without dimming",
  (flexDirection) => {
    const onPress = jest.fn();
    const element = (
      <MobileTabBarButton
        accessibilityRole="button"
        accessibilityLabel="Library"
        accessibilityState={{ selected: true }}
        onPress={onPress}
        style={{
          height: 48,
          flexDirection,
          justifyContent: flexDirection === "column" ? "flex-start" : "center",
          padding: 5,
          borderRadius: 0,
        }}
        android_ripple={{ color: "red" }}
      >
        <Text>Library</Text>
      </MobileTabBarButton>
    );
    const platform = jest.replaceProperty(Platform, "OS", "android");
    try {
      render(element);
    } finally {
      platform.restore();
    }
    const tab = screen.getByRole("button", { name: "Library" });
    expect(tab.props.nativeBackgroundAndroid).toBeUndefined();
    fireEvent(tab, "responderGrant", touch());
    expect(tab).toBeSelected();
    expect(tab).toHaveStyle({
      height: 48,
      justifyContent: "center",
    });
    expect(StyleSheet.flatten(tab.props.style).paddingVertical).toBe(
      flexDirection === "column" ? 0 : undefined,
    );
    expect(StyleSheet.flatten(tab.props.style).borderRadius).toBe(0);
    expect(StyleSheet.flatten(tab.props.style).opacity).toBeUndefined();
    fireEvent(tab, "responderRelease", touch());
    expect(onPress).toHaveBeenCalledTimes(1);
  },
);
