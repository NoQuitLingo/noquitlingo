import React from "react";
import {
  I18nManager,
  ScrollView,
  StyleSheet,
  type ViewStyle,
} from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "../../test/renderWithProviders";
import {
  LibraryCategoryNav,
  MOBILE_LIBRARY_CATEGORIES,
} from "./LibraryCategoryNav";

const mocks = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  return createReactNativeMock(ReactModule);
});
vi.mock("expo-router", () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));
vi.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Headphones: () => null,
  Images: () => null,
  Radio: () => null,
}));

describe("LibraryCategoryNav", () => {
  const originalRtl = I18nManager.isRTL;

  beforeEach(() => {
    mocks.replace.mockReset();
    I18nManager.isRTL = false;
  });

  afterEach(() => {
    I18nManager.isRTL = originalRtl;
  });

  it("exposes exactly Books, Audiobooks, Podcasts, and Comics in order", async () => {
    renderWithProviders(<LibraryCategoryNav activeCategory="books" />);
    await act(async () => {});

    expect(MOBILE_LIBRARY_CATEGORIES.map(({ id }) => id)).toEqual([
      "books",
      "audiobooks",
      "podcasts",
      "comics",
    ]);
    expect(
      MOBILE_LIBRARY_CATEGORIES.map(
        ({ id }) =>
          screen.getByTestId(`mobile-library-category-${id}`).props
            .accessibilityLabel,
      ),
    ).toEqual(["Books", "Audiobooks", "Podcasts", "Comics"]);
    expect(
      screen.getByTestId("mobile-library-category-books").props
        .accessibilityState,
    ).toEqual({ selected: true });
    expect(
      screen.getByTestId("mobile-library-category-audiobooks").props
        .accessibilityState,
    ).toEqual({ selected: false });
  });

  it("replaces the route with the selected domain hub", async () => {
    renderWithProviders(<LibraryCategoryNav activeCategory="books" />);
    await act(async () => {});

    fireEvent.press(screen.getByTestId("mobile-library-category-audiobooks"));
    fireEvent.press(screen.getByTestId("mobile-library-category-podcasts"));
    fireEvent.press(screen.getByTestId("mobile-library-category-comics"));

    expect(mocks.replace.mock.calls).toEqual([
      ["/audiobook"],
      ["/podcast"],
      ["/comic"],
    ]);
    fireEvent.press(screen.getByTestId("mobile-library-category-books"));
    expect(mocks.replace).toHaveBeenCalledTimes(3);
  });

  it("stays horizontally scrollable and reverses logical order in RTL", async () => {
    I18nManager.isRTL = true;
    renderWithProviders(<LibraryCategoryNav activeCategory="podcasts" />);
    await act(async () => {});

    const scroll = screen.UNSAFE_getByType(ScrollView);
    expect(scroll.props.horizontal).toBe(true);
    expect(
      (StyleSheet.flatten(scroll.props.contentContainerStyle) as ViewStyle)
        .flexDirection,
    ).toBe("row-reverse");
  });
});
