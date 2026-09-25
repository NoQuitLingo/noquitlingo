import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@lumoralingo/store";

const mocks = vi.hoisted(() => ({
  mounts: { audiobooks: 0, books: 0, comics: 0 },
  params: {} as { category?: string | string[] },
  setParams: vi.fn(),
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../test/reactNativeTestingMocks");
  const base = createReactNativeMock(ReactModule);
  class PagerAnimatedValue extends base.Animated.Value {
    interpolate(config: unknown) {
      return {
        ...super.interpolate(config),
        interpolate: (next: unknown) => super.interpolate(next),
      };
    }
  }
  return {
    ...base,
    AccessibilityInfo: {
      addEventListener: () => ({ remove: () => undefined }),
      isReduceMotionEnabled: async () => false,
    },
    Animated: {
      ...base.Animated,
      ScrollView: base.ScrollView,
      Text: base.Text,
      Value: PagerAnimatedValue,
      View: base.View,
      event: () => () => undefined,
    },
  };
});

vi.mock("react-native-reanimated", async () => ({
  ...(await import("../test/reactNativeReanimatedMock")),
  scrollTo: () => undefined,
  useAnimatedReaction: () => undefined,
  useAnimatedRef: () => ({ current: null }),
  useScrollOffset: () => undefined,
  useSharedValue: (value: number) => ({ value }),
}));

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => mocks.params,
  useRouter: () => ({ setParams: mocks.setParams }),
}));

vi.mock("../features/sources/screens/BooksLibraryScreen", async () => {
  const ReactModule = await import("react");
  return {
    BooksLibraryScreen: (props: Record<string, unknown>) => {
      ReactModule.useEffect(() => {
        mocks.mounts.books += 1;
      }, []);
      return ReactModule.createElement("BooksLibraryScreen", {
        ...props,
        testID: "books-library-screen",
      });
    },
  };
});

vi.mock("../features/audiobook/screens/AudiobookLibraryScreen", async () => {
  const ReactModule = await import("react");
  return {
    default: (props: Record<string, unknown>) => {
      ReactModule.useEffect(() => {
        mocks.mounts.audiobooks += 1;
      }, []);
      return ReactModule.createElement("AudiobookLibraryScreen", {
        ...props,
        testID: "audiobooks-library-screen",
      });
    },
  };
});

vi.mock("../features/visual-reading/ComicLibraryScreen", async () => {
  const ReactModule = await import("react");
  return {
    default: (props: Record<string, unknown>) => {
      ReactModule.useEffect(() => {
        mocks.mounts.comics += 1;
      }, []);
      return ReactModule.createElement("ComicLibraryScreen", {
        ...props,
        testID: "comics-library-screen",
      });
    },
  };
});

import LibraryTabRoute from "../../app/(tabs)/library";

describe("Library tab route", () => {
  const getPage = (category: "audiobooks" | "books" | "comics") =>
    screen.getByTestId(`library-tab-page-${category}`, {
      includeHiddenElements: true,
    });
  const getScreen = (category: "audiobooks" | "books" | "comics") =>
    screen.getByTestId(`${category}-library-screen`, {
      includeHiddenElements: true,
    });

  beforeEach(() => {
    vi.spyOn(useSettingsStore.persist, "hasHydrated").mockReturnValue(true);
    useSettingsStore.setState({ betaFeaturesEnabled: true });
    mocks.mounts = { audiobooks: 0, books: 0, comics: 0 };
    mocks.params = {};
    mocks.setParams.mockReset();
  });

  it("mounts and retains all three category screens from the first frame", () => {
    render(<LibraryTabRoute />);

    expect(getScreen("books")).toBeTruthy();
    expect(getScreen("audiobooks")).toBeTruthy();
    expect(getScreen("comics")).toBeTruthy();
    expect(mocks.mounts).toEqual({ audiobooks: 1, books: 1, comics: 1 });
    expect(getPage("books").props.pointerEvents).toBe("auto");
    expect(getScreen("books").props.activeInLibraryPager).toBe(true);
    expect(getScreen("comics").props.activeInLibraryPager).toBe(false);
  });

  it.each(["audiobooks", "comics"] as const)(
    "selects the initial %s page without unmounting adjacent pages",
    (category) => {
      mocks.params = { category };

      render(<LibraryTabRoute />);

      expect(getPage(category).props.pointerEvents).toBe("auto");
      expect(getScreen("books")).toBeTruthy();
      expect(getScreen("audiobooks")).toBeTruthy();
      expect(getScreen("comics")).toBeTruthy();
    },
  );

  it("falls back to Books for invalid or repeated category parameters", () => {
    mocks.params = { category: ["comics", "unexpected"] };

    render(<LibraryTabRoute />);

    expect(getPage("books").props.pointerEvents).toBe("auto");
  });

  it("switches categories with a native swipe and no route round trip", () => {
    render(<LibraryTabRoute />);
    fireEvent(screen.getByTestId("library-tab-viewport"), "layout", {
      nativeEvent: { layout: { width: 360 } },
    });
    const pager = screen.getByTestId("library-tab-pager");

    fireEvent(pager, "scrollBeginDrag", {
      nativeEvent: { contentOffset: { x: 0 } },
      timeStamp: 10,
    });
    fireEvent(pager, "scrollEndDrag", {
      nativeEvent: { contentOffset: { x: 360 }, velocity: { x: 1 } },
      timeStamp: 11,
    });
    fireEvent(pager, "momentumScrollEnd", {
      nativeEvent: { contentOffset: { x: 360 } },
      timeStamp: 12,
    });

    expect(getPage("audiobooks").props.pointerEvents).toBe("auto");
    expect(getPage("books").props.pointerEvents).toBe("none");
    expect(mocks.setParams).not.toHaveBeenCalled();
    expect(mocks.mounts).toEqual({ audiobooks: 1, books: 1, comics: 1 });
  });

  it("switches by tab without remounting or a route round trip", () => {
    render(<LibraryTabRoute />);

    fireEvent.press(screen.getByTestId("library-tab-comics"));

    expect(getPage("comics").props.pointerEvents).toBe("auto");
    expect(getPage("books").props.pointerEvents).toBe("none");
    expect(getScreen("books").props.activeInLibraryPager).toBe(false);
    expect(getScreen("comics").props.activeInLibraryPager).toBe(true);
    expect(mocks.setParams).not.toHaveBeenCalled();
    expect(mocks.mounts).toEqual({ audiobooks: 1, books: 1, comics: 1 });
  });

  it("does not remount cover grids when an external category request changes", async () => {
    const view = render(<LibraryTabRoute />);
    mocks.params = { category: "audiobooks" };

    await act(async () => {
      view.rerender(<LibraryTabRoute />);
    });

    expect(getPage("audiobooks").props.pointerEvents).toBe("auto");
    expect(getPage("books").props.pointerEvents).toBe("none");
    expect(mocks.mounts).toEqual({ audiobooks: 1, books: 1, comics: 1 });
  });
});
