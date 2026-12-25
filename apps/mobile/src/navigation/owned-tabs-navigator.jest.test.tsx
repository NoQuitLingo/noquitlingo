import React, { Suspense } from "react";
import { Text, View } from "react-native";
import { act, cleanup, render, screen } from "@testing-library/react-native";
import { OwnedTabs } from "./owned-tabs-navigator.android";

const mockRoutes = [
  { key: "home", name: "nav" },
  { key: "library", name: "library" },
  { key: "podcast", name: "podcast" },
];
let mockState = { key: "tabs", index: 0, routes: mockRoutes };
let mockDescriptors: Record<string, { render(): React.ReactNode }>;
const mockNavigation = { getState: () => mockState };
const mockAdmitted = () => true;
const mockNavigationContent = ({ children }: React.PropsWithChildren) =>
  children;

jest.mock("expo-router", () => ({
  withLayoutContext: (component: unknown) => component,
  useIsFocused: () => true,
}));
jest.mock("expo-router/react-navigation", () => ({
  createNavigatorFactory: (component: unknown) => () => ({
    Navigator: component,
  }),
  useNavigationBuilder: () => ({
    state: mockState,
    descriptors: mockDescriptors,
    navigation: mockNavigation,
    NavigationContent: mockNavigationContent,
  }),
}));
jest.mock("expo-router/js-tabs", () => ({
  BottomTabBarHeightContext: require("react").createContext(0),
}));
jest.mock("@noquitlingo/i18n/react", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("../theme/mobileThemeContext", () => ({
  useMobileTheme: () => ({
    colors: { surface: { canvas: "white" }, text: { muted: "gray" } },
  }),
}));
jest.mock("../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));
jest.mock("./AndroidGlassTabBar.android", () => {
  const { View: MockView } = require("react-native");
  return { __esModule: true, default: () => <MockView testID="native-bar" /> };
});
jest.mock(
  "../../modules/noquitlingo-native-tabs/src/owned-tabs-host.android",
  () => {
    const { View: MockView } = require("react-native");
    return {
      OwnedTabsHost: ({
        frame,
        children,
      }: React.PropsWithChildren<{ frame: { selectedKey: string } }>) => (
        <MockView testID="native-host" accessibilityLabel={frame.selectedKey}>
          {children}
        </MockView>
      ),
    };
  },
);

afterEach(cleanup);

it("keeps selection responsive and discards an interrupted cold page while retaining warm pages", async () => {
  let resolveLibrary!: () => void;
  let libraryReady = false;
  const pendingLibrary = new Promise<void>((resolve) => {
    resolveLibrary = () => {
      libraryReady = true;
      resolve();
    };
  });
  function Library() {
    if (!libraryReady) throw pendingLibrary;
    return <Text>library content</Text>;
  }
  mockState = { key: "tabs", index: 0, routes: mockRoutes };
  mockDescriptors = {
    home: { render: () => <Text>home content</Text> },
    library: { render: () => <Library /> },
    podcast: { render: () => <Text>podcast content</Text> },
  };
  const tree = () => (
    <Suspense fallback={<View testID="blocked-shell" />}>
      <OwnedTabs id="test" epoch="test" isAdmitted={mockAdmitted}>
        {null}
      </OwnedTabs>
    </Suspense>
  );
  const view = render(tree(), { concurrentRoot: true });
  expect(screen.getByText("home content")).toBeTruthy();

  mockState = { ...mockState, index: 1 };
  await act(async () => view.rerender(tree()));
  expect(screen.getByTestId("native-host").props.accessibilityLabel).toBe(
    "library",
  );
  expect(screen.getByTestId("native-bar")).toBeTruthy();
  expect(screen.queryByTestId("blocked-shell")).toBeNull();
  expect(screen.queryByText("library content")).toBeNull();

  mockState = { ...mockState, index: 2 };
  await act(async () => view.rerender(tree()));
  expect(screen.getByTestId("native-host").props.accessibilityLabel).toBe(
    "podcast",
  );
  expect(screen.getByText("podcast content")).toBeTruthy();
  expect(screen.getByText("home content")).toBeTruthy();

  await act(async () => resolveLibrary());
  expect(screen.queryByText("library content")).toBeNull();
  mockState = { ...mockState, index: 0 };
  await act(async () => view.rerender(tree()));
  expect(screen.getByTestId("native-host").props.accessibilityLabel).toBe(
    "home",
  );
  expect(screen.getByText("podcast content")).toBeTruthy();
});
