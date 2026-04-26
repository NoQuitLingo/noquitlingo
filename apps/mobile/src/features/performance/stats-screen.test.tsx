import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
    ActivityIndicator: createHostComponent("ActivityIndicator"),
    Dimensions: {
      get: () => ({ width: 390, height: 844 }),
    },
    Image: createHostComponent("Image"),
    ScrollView: createHostComponent("ScrollView"),
    StyleSheet: {
      create: (styles: any) => styles,
    },
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
  };
});

vi.mock("react-native-safe-area-context", async () => {
  const React = await import("react");

  return {
    SafeAreaView: React.forwardRef<any, any>((props, ref) =>
      React.createElement("SafeAreaView", { ...props, ref }, props.children),
    ),
  };
});

vi.mock("react-native-svg", async () => {
  const React = await import("react");
  const createSvgComponent = (name: string) => (props: any) =>
    React.createElement(name, props, props.children);

  return {
    Circle: createSvgComponent("Circle"),
    Path: createSvgComponent("Path"),
    Svg: createSvgComponent("Svg"),
  };
});

vi.mock("lucide-react-native", async () => {
  const React = await import("react");
  const Icon = (props: any) => React.createElement("Icon", props);

  return {
    AlertTriangle: Icon,
    BarChart2: Icon,
    BookOpen: Icon,
    Brain: Icon,
    Clock: Icon,
    FileText: Icon,
    Lightbulb: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Target: Icon,
  };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet: vi.fn(() => new Promise(() => {})),
}));

vi.mock("@lumoralingo/shared", () => ({
  formatDuration: (minutes: number) => `${minutes}m`,
  formatWordCount: (count: number) => String(count),
  usePerformanceStats: () => ({
    stats: undefined,
    profile: null,
    isLoading: true,
    refetch: vi.fn(),
  }),
}));

vi.mock("../../../src/utils/analyticsTracker", () => ({
  trackScreenView: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

(globalThis as any).React = React;

describe("StatsScreen", () => {
  it("keeps the loading state inside the tab safe-area shell", async () => {
    const { default: StatsScreen } = await import("../../../app/(tabs)/stats");
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(<StatsScreen />);
    });

    expect(tree.toJSON()?.type).toBe("SafeAreaView");
    expect(tree.root.findByType("SafeAreaView").props.edges).toEqual([
      "top",
      "left",
      "right",
    ]);
  });
});
