import React from "react";
import { fireEvent, renderAsync } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";
import { LoginScreen } from "../../../app/auth/login";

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
    AccessibilityInfo: {
      announceForAccessibility: vi.fn(),
      announceForAccessibilityWithOptions: vi.fn(),
    },
    ActivityIndicator: createHostComponent("ActivityIndicator"),
    Keyboard: { dismiss: vi.fn() },
    KeyboardAvoidingView: createHostComponent("KeyboardAvoidingView"),
    Modal: React.forwardRef<any, any>((props, ref) =>
      props.visible
        ? React.createElement("Modal", { ...props, ref }, props.children)
        : null,
    ),
    Platform: {
      OS: "ios",
      select: (options: Record<string, unknown>) =>
        options.ios ?? options.default,
    },
    Pressable: createHostComponent("Pressable"),
    ScrollView: createHostComponent("ScrollView"),
    StyleSheet: {
      create: (styles: unknown) => styles,
      flatten: (style: unknown) =>
        Array.isArray(style)
          ? Object.assign({}, ...style.filter(Boolean))
          : style,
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
    useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: 0 }),
  };
});

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ isFocused: () => true }),
  useRouter: () => ({
    canGoBack: () => false,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  Check: () => null,
  ChevronLeft: () => null,
  Eye: () => null,
  EyeOff: () => null,
  Settings2: () => null,
  X: () => null,
}));

vi.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

vi.mock("./ProviderSignInButtons", () => ({
  ProviderSignInButtons: () => null,
}));

vi.mock("./mobileProviderSignIn", () => ({
  mobileSocialChannel: () => null,
  signInWithMobileProvider: vi.fn(),
  supportsMobileProvider: vi.fn(),
}));

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  vi.spyOn(actual.authService, "checkRegistrationStatus").mockRejectedValue(
    new Error("offline"),
  );
  return actual;
});

vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  validateBackendOriginInput: (value: string) => ({
    ok: true as const,
    origin: value,
  }),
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
  detectExpoApiBaseUrl: vi.fn(),
  readMobileAccountRegistry: vi.fn().mockResolvedValue({
    version: 1,
    activeAccountId: null,
    migratedLegacy: true,
    accounts: [],
    tokensByAccountId: {},
  }),
  rollbackMobileLoginAccountAttempt: vi.fn(),
}));

vi.mock("../../navigation/authGuard", () => ({
  getMobileLoginSuccessRedirect: () => null,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

(globalThis as any).React = React;

describe("LoginScreen keyboard handling", () => {
  it("keeps the form in keyboard-aware scrollable content", async () => {
    const screen = await renderAsync(<LoginScreen />);

    const keyboardAvoider = screen.UNSAFE_getByType(
      "KeyboardAvoidingView" as any,
    );
    expect(keyboardAvoider.props.behavior).toBe("padding");

    const scrollView = screen.UNSAFE_getByType("ScrollView" as any);
    expect(scrollView.props.contentInsetAdjustmentBehavior).toBe("never");
    expect(scrollView.props.contentInset).toEqual({
      bottom: 0,
      left: 0,
      right: 0,
      top: 0,
    });
    expect(scrollView.props.scrollIndicatorInsets).toEqual({
      bottom: 0,
      left: 0,
      right: 0,
      top: 0,
    });
    expect(scrollView.props.keyboardShouldPersistTaps).toBe("handled");
    expect(scrollView.props.contentContainerStyle).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          justifyContent: "center",
        }),
      ]),
    );
  });

  it("keeps advanced settings in a separate keyboard-aware modal", async () => {
    const screen = await renderAsync(<LoginScreen />);
    fireEvent.press(screen.getByLabelText(/Open sign-in options/));

    const scrollViews = screen.UNSAFE_getAllByType("ScrollView" as any);
    expect(scrollViews).toHaveLength(2);
    expect(scrollViews[0].props.contentContainerStyle).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          justifyContent: "center",
        }),
      ]),
    );
    expect(scrollViews[1].props.keyboardShouldPersistTaps).toBe("handled");
  });
});
