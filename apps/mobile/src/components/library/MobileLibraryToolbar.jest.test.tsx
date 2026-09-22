import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

jest.mock("lucide-react-native", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const Icon = (props: Record<string, unknown>) =>
    ReactRuntime.createElement("Icon", { ...props, testID: "toolbar-icon" });
  return { Plus: Icon, RefreshCw: Icon, Search: Icon, X: Icon };
});

import { MobileLibraryToolbar } from "./MobileLibraryToolbar";
import { IconButton } from "../ui/IconButton";
import { MobileThemeScope } from "../../theme/MobileThemeScope";

describe("MobileLibraryToolbar", () => {
  it("keeps summary, icon-plus-Add, refresh, and search controls aligned", () => {
    const onAdd = jest.fn();
    const onRefresh = jest.fn();
    const onSearch = jest.fn();
    render(
      <MobileLibraryToolbar
        addAction={{ accessibilityLabel: "Add files", onPress: onAdd }}
        itemCount={3}
        onRefresh={onRefresh}
        search={{ noun: "books", onChange: onSearch, query: "reader" }}
      />,
    );

    expect(
      StyleSheet.flatten(screen.getByText("3 items").props.style),
    ).toMatchObject({ fontSize: 12 });
    expect(screen.getByText("Add")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Add files" }));
    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.changeText(screen.getByLabelText("Search books"), "notes");
    fireEvent.press(
      screen.getByRole("button", { name: "Clear library search" }),
    );

    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onSearch.mock.calls).toEqual([["notes"], [""]]);
  });

  it.each(["light", "dark"] as const)(
    "matches Podcast action sizing and neutral paint in %s theme",
    (theme) => {
      render(
        <MobileThemeScope theme={theme}>
          <IconButton
            accessibilityLabel="Podcast reference"
            icon={null}
            onPress={jest.fn()}
            style={{ borderRadius: 999 }}
          />
          <MobileLibraryToolbar
            addAction={{ accessibilityLabel: "Add files", onPress: jest.fn() }}
            itemCount={3}
            onRefresh={jest.fn()}
          />
        </MobileThemeScope>,
      );
      const reference = StyleSheet.flatten(
        screen.getByRole("button", { name: "Podcast reference" }).props.style,
      );
      for (const name of ["Add files", "Refresh"]) {
        const button = screen.getByRole("button", { name });
        expect(button).toHaveStyle({
          height: 36,
          borderRadius: reference.borderRadius,
          borderWidth: reference.borderWidth,
          borderColor: reference.borderColor,
          backgroundColor: reference.backgroundColor,
        });
        expect(button.props.hitSlop).toBe(4);
        const style = StyleSheet.flatten(button.props.style);
        expect(style.shadowOpacity ?? 0).toBe(0);
        expect(style.elevation ?? 0).toBe(0);
      }
      expect(screen.getByRole("button", { name: "Refresh" })).toHaveStyle({
        width: 36,
      });
      expect(screen.getByText("Add")).toHaveStyle({
        fontSize: 12,
        fontWeight: "500",
      });
      const icons = screen.getAllByTestId("toolbar-icon");
      expect(icons.map((icon) => icon.props.size)).toEqual([14, 14]);
    },
  );

  it("keeps the compact refresh action disabled and busy during a refresh", () => {
    const onRefresh = jest.fn();
    render(
      <MobileLibraryToolbar
        itemCount={3}
        isRefreshPending
        onRefresh={onRefresh}
      />,
    );
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button).toBeDisabled();
    expect(button.props.accessibilityState.busy).toBe(true);
    fireEvent.press(button);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(button).toHaveStyle({ height: 36, width: 36 });
  });

  it("reserves summary space while the item count is loading", () => {
    render(<MobileLibraryToolbar itemCount={null} />);

    expect(screen.getByRole("progressbar", { name: "Loading…" })).toBeTruthy();
    expect(screen.queryByText(/items?$/)).toBeNull();
  });
});
