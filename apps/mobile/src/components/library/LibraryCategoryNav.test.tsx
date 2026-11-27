import React from "react";
import { useSettingsStore } from "@lumoralingo/store";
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
vi.mock("@lumoralingo/shared/client-policy", () => ({
  useBetaOptInAvailable: () => true,
}));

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
}));

describe("LibraryCategoryNav", () => {
  const originalRtl = I18nManager.isRTL;

  beforeEach(() => {
    vi.spyOn(useSettingsStore.persist, "hasHydrated").mockReturnValue(true);
    useSettingsStore.setState({ betaFeaturesEnabled: true });
    mocks.replace.mockReset();
    I18nManager.isRTL = false;
  });

  afterEach(() => {
    I18nManager.isRTL = originalRtl;
  });

  it("exposes exactly Books, Audiobooks, and Comics in order", async () => {
    renderWithProviders(<LibraryCategoryNav activeCategory="books" />);
    await act(async () => {});

    expect(MOBILE_LIBRARY_CATEGORIES.map(({ id }) => id)).toEqual([
      "books",
      "audiobooks",
      "comics",
    ]);
    expect(
      MOBILE_LIBRARY_CATEGORIES.map(
        ({ id }) =>
          screen.getByTestId(`mobile-library-category-${id}`).props
            .accessibilityLabel,
      ),
    ).toEqual(["Books", "Audiobooks", "Comics (Beta)"]);
    expect(
      screen.getByTestId("mobile-library-category-books").props
        .accessibilityState,
    ).toEqual({ selected: true });
    expect(
      screen.getByTestId("mobile-library-category-audiobooks").props
        .accessibilityState,
    ).toEqual({ selected: false });
  });

  it("matches the Podcast top-tab spacing and selected indicator", async () => {
    renderWithProviders(<LibraryCategoryNav activeCategory="books" />);
    await act(async () => {});

    const scroll = screen.UNSAFE_getByType(ScrollView);
    expect(StyleSheet.flatten(scroll.props.style)).toMatchObject({
      flexGrow: 0,
      marginHorizontal: 16,
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("mobile-library-category-books").props.style,
      ),
    ).toMatchObject({
      flexShrink: 0,
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 12,
    });
    expect(
      StyleSheet.flatten(screen.getByText("Books").props.style),
    ).toMatchObject({
      fontSize: 12,
      fontWeight: "700",
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("mobile-library-category-books-indicator").props
          .style,
      ),
    ).toMatchObject({ bottom: 0, height: 2 });
    expect(
      screen.queryByTestId("mobile-library-category-comics-indicator"),
    ).toBeNull();
  });

  it("switches categories inside the Library tab", async () => {
    renderWithProviders(<LibraryCategoryNav activeCategory="books" />);
    await act(async () => {});

    fireEvent.press(screen.getByTestId("mobile-library-category-audiobooks"));
    fireEvent.press(screen.getByTestId("mobile-library-category-comics"));

    expect(mocks.replace.mock.calls).toEqual([
      ["/(tabs)/library?category=audiobooks"],
      ["/(tabs)/library?category=comics"],
    ]);
    fireEvent.press(screen.getByTestId("mobile-library-category-books"));
    expect(mocks.replace).toHaveBeenCalledTimes(2);
  });

  it("returns from another category to Books inside the Library tab", async () => {
    renderWithProviders(<LibraryCategoryNav activeCategory="audiobooks" />);
    await act(async () => {});

    fireEvent.press(screen.getByTestId("mobile-library-category-books"));

    expect(mocks.replace).toHaveBeenCalledWith("/(tabs)/library");
  });

  it("stays horizontally scrollable and reverses logical order in RTL", async () => {
    I18nManager.isRTL = true;
    renderWithProviders(<LibraryCategoryNav activeCategory="audiobooks" />);
    await act(async () => {});

    const scroll = screen.UNSAFE_getByType(ScrollView);
    expect(scroll.props.horizontal).toBe(true);
    expect(
      (StyleSheet.flatten(scroll.props.contentContainerStyle) as ViewStyle)
        .flexDirection,
    ).toBe("row-reverse");
  });
});
