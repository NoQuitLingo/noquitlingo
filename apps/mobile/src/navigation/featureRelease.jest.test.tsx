import React from "react";
import { I18nManager, Platform, StyleSheet, Text } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders as render } from "../test/renderWithProviders";
import { useSettingsStore } from "@noquitlingo/store";
import { useBetaOptInAvailable } from "@noquitlingo/shared/client-policy";
import { FeatureRoute } from "../components/FeatureRoute";
import LibraryTabRoute from "../../app/(tabs)/library";

let mockParams: { category?: string } = {};
const mockMount = jest.fn();
const mockUnmount = jest.fn();
jest.mock("@noquitlingo/shared/client-policy", () => ({
  useBetaOptInAvailable: jest.fn(),
  useClientPolicyReady: () => true,
}));
jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Headphones: () => null,
  Images: () => null,
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  Redirect: ({ href }: { href: string }) =>
    require("react").createElement(
      require("react-native").Text,
      null,
      `Redirect: ${href}`,
    ),
}));
jest.mock("react-native-gesture-handler", () =>
  require("../test/reactNativeGestureHandlerMock"),
);
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useAnimatedRef: () => require("react").useRef(null),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  useAnimatedStyle: (factory: () => unknown) => ({
    __animatedStyleFactory: factory,
  }),
  useAnimatedReaction: jest.fn(),
  runOnUI: (fn: unknown) => fn,
}));
jest.mock("../features/sources/screens/BooksLibraryScreen", () => ({
  BooksLibraryScreen: () => {
    require("react").useEffect(() => {
      mockMount("books");
      return () => mockUnmount("books");
    }, []);
    return require("react").createElement(
      require("react-native").Text,
      null,
      "Books shelf",
    );
  },
}));
jest.mock("../features/audiobook/screens/AudiobookLibraryScreen", () => ({
  __esModule: true,
  default: () => {
    require("react").useEffect(() => {
      mockMount("audiobooks");
      return () => mockUnmount("audiobooks");
    }, []);
    return require("react").createElement(
      require("react-native").Text,
      null,
      "Audiobooks shelf",
    );
  },
}));
jest.mock("../features/visual-reading/ComicLibraryScreen", () => ({
  __esModule: true,
  default: () => {
    require("react").useEffect(() => {
      mockMount("comics");
      return () => mockUnmount("comics");
    }, []);
    return require("react").createElement(
      require("react-native").Text,
      null,
      "Comics shelf",
    );
  },
}));

beforeEach(() => {
  mockParams = {};
  jest.clearAllMocks();
  jest.mocked(useBetaOptInAvailable).mockReturnValue(false);
  jest.spyOn(useSettingsStore.persist, "hasHydrated").mockReturnValue(true);
  useSettingsStore.setState({ betaFeaturesEnabled: false });
});
afterEach(async () => {
  await act(async () => {});
  jest.restoreAllMocks();
});

it("keeps a Comics deep link unavailable when the server denies Beta despite saved opt-in", () => {
  mockParams = { category: "comics" };
  useSettingsStore.setState({ betaFeaturesEnabled: true });
  render(<LibraryTabRoute />);
  expect(screen.getByRole("tab", { name: "Books" })).toBeSelected();
  expect(screen.queryByRole("tab", { name: /Comics/ })).toBeNull();
  expect(mockMount).not.toHaveBeenCalledWith("comics");
  expect(useSettingsStore.getState().betaFeaturesEnabled).toBe(true);
});

it.each([false, true])(
  "removes the active comic page without remounting retained shelves (RTL %s)",
  async (rtl) => {
    const originalRtl = I18nManager.isRTL;
    I18nManager.isRTL = rtl;
    try {
      jest.mocked(useBetaOptInAvailable).mockReturnValue(true);
      useSettingsStore.setState({ betaFeaturesEnabled: true });
      render(<LibraryTabRoute />);
      fireEvent(screen.getByTestId("library-tab-viewport"), "layout", {
        nativeEvent: { layout: { width: 360 } },
      });
      fireEvent.press(screen.getByRole("tab", { name: "Comics (Beta)" }));
      expect(screen.getByText("Comics shelf")).toBeTruthy();
      await act(async () => {
        useSettingsStore.getState().setBetaFeaturesEnabled(false);
      });
      expect(
        screen.queryByText("Comics shelf", { includeHiddenElements: true }),
      ).toBeNull();
      expect(screen.getByRole("tab", { name: "Books" })).toBeSelected();
      expect(mockUnmount).toHaveBeenCalledWith("comics");
      expect(mockUnmount).not.toHaveBeenCalledWith("books");
      expect(mockUnmount).not.toHaveBeenCalledWith("audiobooks");
      const pageStyle = StyleSheet.flatten(
        screen.getByTestId("library-tab-pager").props.style,
      );
      const { translateX } = pageStyle.__animatedStyleFactory().transform[0];
      if (Platform.OS === "ios") {
        // Translation is relative to the full two-page track, not the viewport.
        expect(pageStyle.width).toBe("200%");
        expect(translateX).toBe(rtl ? "-50%" : "0%");
      } else {
        expect(translateX).toBeCloseTo(rtl ? -360 : 0);
      }
      await act(async () => {
        useSettingsStore.getState().setBetaFeaturesEnabled(true);
      });
      expect(screen.getByRole("tab", { name: "Comics (Beta)" })).toBeTruthy();
      expect(
        mockMount.mock.calls.filter(([name]) => name === "books"),
      ).toHaveLength(1);
    } finally {
      I18nManager.isRTL = originalRtl;
    }
  },
);

it("does not replay an old comic category command when Beta changes", async () => {
  jest.mocked(useBetaOptInAvailable).mockReturnValue(true);
  mockParams = { category: "comics" };
  useSettingsStore.setState({ betaFeaturesEnabled: true });
  render(<LibraryTabRoute />);
  fireEvent.press(screen.getByRole("tab", { name: "Audiobooks" }));
  await act(async () => {
    useSettingsStore.getState().setBetaFeaturesEnabled(false);
  });
  expect(screen.getByRole("tab", { name: "Audiobooks" })).toBeSelected();
  await act(async () => {
    useSettingsStore.getState().setBetaFeaturesEnabled(true);
  });
  expect(screen.getByRole("tab", { name: "Audiobooks" })).toBeSelected();
});

it("waits for local hydration before admitting or redirecting a Beta route", async () => {
  jest.mocked(useBetaOptInAvailable).mockReturnValue(true);
  let ready = false;
  let finish: (() => void) | undefined;
  jest
    .spyOn(useSettingsStore.persist, "hasHydrated")
    .mockImplementation(() => ready);
  jest
    .spyOn(useSettingsStore.persist, "onFinishHydration")
    .mockImplementation((listener) => {
      finish = () => listener(useSettingsStore.getState());
      return () => {};
    });
  function Reader() {
    mockMount("reader");
    return <Text>Comic reader</Text>;
  }
  const view = render(
    <FeatureRoute feature="comics">
      <Reader />
    </FeatureRoute>,
  );
  expect(mockMount).not.toHaveBeenCalled();
  expect(screen.queryByText(/Redirect/)).toBeNull();
  await act(async () => {
    useSettingsStore.setState({ betaFeaturesEnabled: true });
    ready = true;
    finish?.();
  });
  expect(screen.getByText("Comic reader")).toBeTruthy();
  await act(async () => {
    useSettingsStore.getState().setBetaFeaturesEnabled(false);
  });
  expect(screen.queryByText("Comic reader")).toBeNull();
  expect(screen.getByText(/Redirect:/)).toBeTruthy();
  view.unmount();
});
