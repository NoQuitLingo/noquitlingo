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
  it("puts search, Add, and Refresh on one row without a separate item summary", () => {
    const onAdd = jest.fn();
    const onRefresh = jest.fn();
    const onSearch = jest.fn();
    render(
      <MobileLibraryToolbar
        addAction={{ accessibilityLabel: "Add files", onPress: onAdd }}
        onRefresh={onRefresh}
        search={{ noun: "books", onChange: onSearch, query: "reader" }}
      />,
    );

    const toolbar = screen.getByTestId("mobile-library-toolbar");
    expect(toolbar).toHaveStyle({ flexDirection: "row", alignItems: "center" });
    expect(
      toolbar.children.map((child) =>
        typeof child === "string" ? child : child.props.testID,
      ),
    ).toEqual(["mobile-library-search", "mobile-library-actions"]);
    expect(screen.getByTestId("mobile-library-search")).toHaveStyle({
      flex: 1,
      minWidth: 0,
    });
    expect(screen.getByTestId("mobile-library-actions")).toHaveStyle({
      flexShrink: 0,
    });
    expect(screen.getByLabelText("Search books")).toHaveStyle({
      flex: 1,
      minWidth: 0,
    });
    expect(screen.queryByText(/\d+ items?$/)).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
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
            onRefresh={jest.fn()}
            search={{ noun: "books", onChange: jest.fn(), query: "" }}
          />
        </MobileThemeScope>,
      );
      const reference = StyleSheet.flatten(
        screen.getByRole("button", { name: "Podcast reference" }).props.style,
      );
      const search = screen.getByTestId("mobile-library-search");
      expect(search).toHaveStyle({
        height: 36,
        borderRadius: reference.borderRadius,
        borderWidth: reference.borderWidth,
        borderColor: reference.borderColor,
        backgroundColor: reference.backgroundColor,
      });
      const searchStyle = StyleSheet.flatten(search.props.style);
      expect(searchStyle.shadowOpacity ?? 0).toBe(0);
      expect(searchStyle.elevation ?? 0).toBe(0);
      const inputStyle = StyleSheet.flatten(
        screen.getByLabelText("Search books").props.style,
      );
      expect(inputStyle.minHeight ?? 0).toBeLessThanOrEqual(34);
      expect(inputStyle.paddingVertical).toBe(0);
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
      expect(icons.map((icon) => icon.props.size)).toEqual([14, 14, 14]);
    },
  );

  it("keeps the compact refresh action disabled and busy during a refresh", () => {
    const onRefresh = jest.fn();
    render(<MobileLibraryToolbar isRefreshPending onRefresh={onRefresh} />);
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button).toBeDisabled();
    expect(button.props.accessibilityState.busy).toBe(true);
    fireEvent.press(button);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(button).toHaveStyle({ height: 36, width: 36 });
  });

  it("renders search and refresh without an Add action for Comics", () => {
    render(
      <MobileLibraryToolbar
        onRefresh={jest.fn()}
        search={{ noun: "comics", onChange: jest.fn(), query: "" }}
      />,
    );

    expect(screen.getByLabelText("Search comics")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(screen.queryByText("Add")).toBeNull();
    expect(screen.queryByLabelText("Clear library search")).toBeNull();
  });

  it("does not reserve an empty summary or toolbar when no controls are supplied", () => {
    render(<MobileLibraryToolbar />);

    expect(screen.queryByTestId("mobile-library-toolbar")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
});
