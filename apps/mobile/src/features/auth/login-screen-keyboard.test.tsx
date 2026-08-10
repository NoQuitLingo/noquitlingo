import React from "react";
import { fireEvent, render } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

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
    KeyboardAvoidingView: createHostComponent("KeyboardAvoidingView"),
    Platform: {
      OS: "ios",
      select: (options: Record<string, unknown>) => options.ios ?? options.default,
    },
    ScrollView: createHostComponent("ScrollView"),
    StyleSheet: {
      create: (styles: unknown) => styles,
    },
    Switch: createHostComponent("Switch"),
    Text: createHostComponent("Text"),
    TextInput: createHostComponent("TextInput"),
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

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({
    canGoBack: () => false,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock("@lumoralingo/shared", () => ({
  normalizeBackendOrigin: (value: string) => value,
}));

vi.mock("@lumoralingo/store", () => {
  const authState = {
    login: vi.fn(),
  };
  const settingsState = {
    backendBaseUrl: "",
    backendOverrideEnabled: false,
    setBackendBaseUrl: vi.fn(),
    setBackendOverrideEnabled: vi.fn(),
  };

  return {
    useAuthStore: (selector: (state: typeof authState) => unknown) =>
      selector(authState),
    useSettingsStore: (selector: (state: typeof settingsState) => unknown) =>
      selector(settingsState),
  };
});

vi.mock("../../lib/platform-init", () => ({
  beginMobileLoginAccountAttempt: vi.fn(),
  getApiBaseUrl: () => "http://127.0.0.1:8000",
  initializeAuthRuntimeFromStorage: vi.fn(),
  rollbackMobileLoginAccountAttempt: vi.fn(),
}));

vi.mock("../../navigation/authGuard", () => ({
  getMobileLoginSuccessRedirect: () => null,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

(globalThis as any).React = React;

describe("LoginScreen keyboard handling", () => {
  it("keeps the form in keyboard-aware scrollable content", async () => {
    const { LoginScreen } = await import("../../../app/auth/login");

    const screen = render(<LoginScreen />);

    const keyboardAvoider = screen.UNSAFE_getByType("KeyboardAvoidingView" as any);
    expect(keyboardAvoider.props.behavior).toBe("padding");

    const scrollView = screen.UNSAFE_getByType("ScrollView" as any);
    expect(scrollView.props.contentInsetAdjustmentBehavior).toBe("automatic");
    expect(scrollView.props.keyboardShouldPersistTaps).toBe("handled");
    expect(scrollView.props.contentContainerStyle).toMatchObject({
      flexGrow: 1,
      justifyContent: "center",
    });
  });

  it("top-aligns expanded connection settings so all content stays scrollable", async () => {
    const { LoginScreen } = await import("../../../app/auth/login");

    const screen = render(<LoginScreen />);
    fireEvent.press(screen.getByLabelText("Show connection settings"));

    const scrollView = screen.UNSAFE_getByType("ScrollView" as any);
    const styles = Array.isArray(scrollView.props.contentContainerStyle)
      ? scrollView.props.contentContainerStyle
      : [scrollView.props.contentContainerStyle];
    expect(Object.assign({}, ...styles.filter(Boolean))).toMatchObject({
      flexGrow: 1,
      justifyContent: "flex-start",
      paddingBottom: 32,
    });
  });
});
