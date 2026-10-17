import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { ScrollView } from "react-native-gesture-handler";

import "react-native-gesture-handler/jestSetup";

import { LibraryCollectionFilter } from "./LibraryCollectionFilter";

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
