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
    "keeps themed toolbar actions legible with accessible hit targets (%s)",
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
      expect(screen.getByTestId("mobile-library-search")).toHaveStyle({
        backgroundColor: reference.backgroundColor,
      });
      for (const name of ["Add files", "Refresh"]) {
        const button = screen.getByRole("button", { name });
        const style = StyleSheet.flatten(button.props.style);
        expect(style.backgroundColor).toBe(reference.backgroundColor);
        expect(
          Number(style.height) + 2 * Number(button.props.hitSlop ?? 0),
        ).toBeGreaterThanOrEqual(44);
      }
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
