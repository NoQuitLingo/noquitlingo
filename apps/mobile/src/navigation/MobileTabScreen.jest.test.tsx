import React from "react";
import { Text } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { MobileTabScreen, MobileTabTopInsetProvider } from "./MobileTabScreen";

let mockInsets = { top: 40, right: 6, bottom: 24, left: 4 };

jest.mock("react-native-safe-area-context", () => {
  const { createContext, useContext } =
    jest.requireActual<typeof import("react")>("react");
  const SafeAreaInsetsContext = createContext<typeof mockInsets | null>(null);
  return {
    SafeAreaInsetsContext,
    useSafeAreaInsets: () => useContext(SafeAreaInsetsContext) ?? mockInsets,
  };
});

it.each([
  { top: 40, right: 6, bottom: 24, left: 4 },
  { top: 0, right: 44, bottom: 21, left: 44 },
  { top: 0, right: 0, bottom: 0, left: 0 },
])("reserves the ready provider's insets on the first render: %j", (insets) => {
  mockInsets = insets;
  render(
    <MobileTabScreen testID="tab-screen">
      <Text>Tab content</Text>
    </MobileTabScreen>,
  );

  // No native attachment or layout event is needed to establish this geometry.
  expect(screen.getByTestId("tab-screen")).toHaveStyle({
    flex: 1,
    paddingTop: insets.top,
    paddingRight: insets.right,
    paddingBottom: 0,
    paddingLeft: insets.left,
  });
  expect(screen.getByText("Tab content")).toBeOnTheScreen();
});

it("reserves the navigator's top inset before the iOS tab measures its own", () => {
  mockInsets = { top: 62, right: 0, bottom: 34, left: 0 };
  const scene = (top: number) => (
    <MobileTabTopInsetProvider>
      <SafeAreaInsetsContext.Provider
        value={{ top, right: 6, bottom: 80, left: 4 }}
      >
        <MobileTabScreen preferNavigatorTopInset testID="library-screen">
          <Text>Books</Text>
        </MobileTabScreen>
      </SafeAreaInsetsContext.Provider>
    </MobileTabTopInsetProvider>
  );

  const view = render(scene(0));
  expect(screen.getByTestId("library-screen")).toHaveStyle({
    paddingTop: 62,
    paddingRight: 6,
    paddingBottom: 0,
    paddingLeft: 4,
  });
  view.rerender(scene(62));
  expect(screen.getByTestId("library-screen")).toHaveStyle({ paddingTop: 62 });
});

it("updates genuine inset changes without remounting the tab content", () => {
  mockInsets = { top: 40, right: 0, bottom: 24, left: 0 };
  const content = (
    <MobileTabScreen testID="tab-screen">
      <Text>Retained tab content</Text>
    </MobileTabScreen>
  );
  const view = render(content);
  const title = screen.getByText("Retained tab content");

  mockInsets = { top: 0, right: 44, bottom: 21, left: 44 };
  view.rerender(
    <MobileTabScreen testID="tab-screen">
      <Text>Retained tab content</Text>
    </MobileTabScreen>,
  );

  expect(screen.getByTestId("tab-screen")).toHaveStyle({
    paddingTop: 0,
    paddingRight: 44,
    paddingBottom: 0,
    paddingLeft: 44,
  });
  expect(screen.getByText("Retained tab content")).toBe(title);
});
