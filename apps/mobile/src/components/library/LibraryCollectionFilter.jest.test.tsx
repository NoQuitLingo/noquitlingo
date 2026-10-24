import React from "react";
import { StyleSheet, View } from "react-native";
import {
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { ScrollView } from "react-native-gesture-handler";

import "react-native-gesture-handler/jestSetup";

import { LibraryCollectionFilter } from "./LibraryCollectionFilter";
import { defaultMobileTheme } from "../../theme/mobileTheme";

// React selection commits before a native animation can advance its fill.
// Keep the animated-style snapshot from that render to exercise this boundary.
jest.mock("react-native-reanimated", () =>
  require("../../test/reactNativeReanimatedMock"),
);

const mockHaptic = jest.fn();
jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

const options = [
  { key: "fiction", label: "Fiction", count: 8 },
  { key: "history", label: "History", count: 4 },
];

it("gives the horizontal collection rail native gesture ownership before the surrounding pager", () => {
  const onSelect = jest.fn();
  const { UNSAFE_getByType, rerender } = render(
    <LibraryCollectionFilter
      activeCollectionKey={null}
      itemCount={12}
      onSelect={onSelect}
      options={options}
    />,
  );
  // Adapter contract: JS scroll events cannot simulate Android interception.
  // Claim horizontal drags natively without cancelling RN chip taps on DOWN.
  const rail = UNSAFE_getByType(ScrollView);
  expect(rail.props).toMatchObject({
    horizontal: true,
    nestedScrollEnabled: true,
    disallowInterruption: true,
    shouldActivateOnStart: false,
  });
  expect(mockHaptic).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: /Fiction/ }));
  expect(mockHaptic).toHaveBeenCalledTimes(1);
  expect(mockHaptic).toHaveBeenCalledWith("selection");
  expect(onSelect).toHaveBeenLastCalledWith("fiction");
  rerender(
    <LibraryCollectionFilter
      activeCollectionKey="fiction"
      itemCount={12}
      onSelect={onSelect}
      options={options}
      resetVersion={1}
    />,
  );
  expect(screen.getByRole("button", { name: /Fiction/ })).toBeSelected();
  fireEvent.press(screen.getByRole("button", { name: /Fiction/ }));
  expect(mockHaptic).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("library-collection-filter-scroll-1")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: /All collections/ }));
  expect(onSelect).toHaveBeenLastCalledWith(null);
});

it("keeps collection controls without announcing an unknown total as zero", () => {
  const props = { activeCollectionKey: null, onSelect: jest.fn(), options };
  const view = render(<LibraryCollectionFilter {...props} itemCount={null} />);
  expect(
    screen.queryByRole("button", { name: "All collections, 0 items" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: /All collections, Loading/ }),
  ).toBeTruthy();
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Fiction, 8 items" })).toBeTruthy();
  view.rerender(<LibraryCollectionFilter {...props} itemCount={0} />);
  expect(
    screen.getByRole("button", { name: "All collections, 0 items" }),
  ).toBeTruthy();
});

it("keeps the chip fill and label aligned on the first selection commit", () => {
  const props = { itemCount: 12, onSelect: jest.fn(), options };
  const view = render(
    <LibraryCollectionFilter {...props} activeCollectionKey={null} />,
  );
  const rail = screen.getByTestId("library-collection-filter-scroll-0");
  view.rerender(
    <LibraryCollectionFilter {...props} activeCollectionKey="fiction" />,
  );

  const selected = screen.getByRole("button", { name: /Fiction/ });
  const previous = screen.getByRole("button", { name: /All collections/ });
  const backgrounds = (chip: typeof selected) =>
    new Set(
      [chip, ...within(chip).UNSAFE_queryAllByType(View)]
        .map((node) => StyleSheet.flatten(node.props.style)?.backgroundColor)
        .filter((color) => color !== undefined),
    );
  expect(selected).toBeSelected();
  expect(within(selected).getByText("Fiction")).toHaveStyle({
    color: defaultMobileTheme.colors.action.primaryFg,
  });
  expect(backgrounds(selected)).toEqual(
    new Set([defaultMobileTheme.colors.action.primaryBg]),
  );
  expect(backgrounds(previous)).toEqual(
    new Set([defaultMobileTheme.colors.surface.card]),
  );
  fireEvent(selected, "pressIn");
  expect(backgrounds(selected)).toEqual(
    new Set([defaultMobileTheme.colors.action.primaryBgPressed]),
  );
  fireEvent(selected, "pressOut");
  expect(backgrounds(selected)).toEqual(
    new Set([defaultMobileTheme.colors.action.primaryBg]),
  );
  expect(screen.getByTestId("library-collection-filter-scroll-0")).toBe(rail);
});
