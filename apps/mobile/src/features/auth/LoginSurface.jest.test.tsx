import React from "react";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import {
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  LoginSurface,
  type LoginSurfaceActions,
  type LoginSurfaceState,
} from "./LoginSurface";

jest.mock("lucide-react-native", () => ({
  ArrowRight: "ArrowRight",
  Check: "Check",
  ChevronDown: "ChevronDown",
  ChevronLeft: "ChevronLeft",
  ChevronRight: "ChevronRight",
  Cloud: "Cloud",
  Eye: "Eye",
  EyeOff: "EyeOff",
  Mail: "Mail",
  Server: "Server",
  X: "X",
}));

const initialSafeAreaMetrics = {
  frame: { height: 844, width: 390, x: 0, y: 0 },
  insets: { bottom: 34, left: 0, right: 0, top: 59 },
};

function renderLoginSurface(element: React.ReactElement) {
  return render(
    <SafeAreaProvider initialMetrics={initialSafeAreaMetrics}>
      {element}
    </SafeAreaProvider>,
  );
}

const baseState: LoginSurfaceState = {
  activeSavedAccountId: null,
  advancedOpen: false,
  backendBaseUrl: "",
  backendOverrideEnabled: false,
  connectionError: null,
  email: "learner@example.com",
  error: null,
  loading: false,
  mode: "normal",
  password: "password",
  savedAccounts: [],
  savedAccountError: null,
  switchingAccountId: null,
};

function createActions(): jest.Mocked<LoginSurfaceActions> {
  return {
    changeBackendBaseUrl: jest.fn(),
    changeEmail: jest.fn(),
    changePassword: jest.fn(),
    closeAdvanced: jest.fn(),
    openAccountManager: jest.fn(),
    openAdvanced: jest.fn(),
    openRegistration: jest.fn(),
    selectBackendMode: jest.fn(),
    submit: jest.fn(),
    useSavedAccount: jest.fn(),
  };
}

describe("LoginSurface", () => {
  it("opens on the method picker with a Cloud selector, not the password form", () => {
    const actions = createActions();

    renderLoginSurface(<LoginSurface actions={actions} state={baseState} />);

    expect(screen.getByText("NoQuitLingo")).toBeVisible();
    expect(screen.getByRole("header", { name: "Welcome" })).toBeVisible();
    expect(screen.getByText("NoQuitLingo Cloud")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Sign in with email" }),
    ).toBeVisible();
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByText("Create account")).toBeNull();

    fireEvent.press(screen.getByLabelText(/Open sign-in options/));
    expect(actions.openAdvanced).toHaveBeenCalledTimes(1);
  });

  it("offers invitation signup from Welcome in Simplified Chinese", async () => {
    const actions = createActions();
    const runtime = await createI18nRuntime({ locale: "zh-CN" });

    renderLoginSurface(
      <I18nProvider runtime={runtime}>
        <LoginSurface
          actions={actions}
          state={baseState}
          showCreateAccount
          requiresInvite
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("header", { name: "欢迎使用" })).toBeVisible();
    expect(screen.getByText("有邀请码？")).toBeVisible();
    await userEvent
      .setup()
      .press(screen.getByRole("button", { name: "创建账号" }));
    expect(actions.openRegistration).toHaveBeenCalledTimes(1);
  });

  it("keeps the artwork and invitation link on Android Welcome only", () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    try {
      const actions = createActions();
      renderLoginSurface(
        <LoginSurface
          actions={actions}
          state={baseState}
          showCreateAccount
          requiresInvite
          welcomeArtwork={<View testID="welcome-art" />}
        />,
      );

      expect(screen.getByTestId("welcome-art")).toBeVisible();
      fireEvent.press(
        screen.getByRole("link", { name: /Have an invite\? Create account/ }),
      );
      expect(actions.openRegistration).toHaveBeenCalledTimes(1);
      fireEvent.press(
        screen.getByRole("button", { name: "Sign in with email" }),
      );
      expect(screen.queryByTestId("welcome-art")).toBeNull();
      expect(screen.queryByText("Create account")).toBeNull();
    } finally {
      platform.restore();
    }
  });

  it("keeps account and backend actions inside the advanced modal", () => {
    const actions = createActions();

    const rendered = renderLoginSurface(
      <LoginSurface
        actions={actions}
        state={{
          ...baseState,
          advancedOpen: true,
          savedAccounts: [
            {
              backendBaseUrl: "https://reader.example.com",
              email: "reader@example.com",
              id: "reader",
            },
          ],
          savedAccountError: "Saved session expired.",
        }}
      />,
    );

    expect(
      screen.getByRole("header", { name: "Accounts & servers" }),
    ).toBeVisible();
    expect(screen.getByText("Saved Accounts")).toBeVisible();
    expect(screen.getByText("Saved session expired.")).toBeVisible();
    expect(screen.getByText("Server")).toBeVisible();
    expect(
      screen.getByRole("radio", { name: "NoQuitLingo Cloud" }),
    ).toBeChecked();
    expect(screen.queryByRole("button", { name: "Save server" })).toBeNull();

    fireEvent.press(screen.getByLabelText(/Use reader@example.com/));
    expect(actions.useSavedAccount).toHaveBeenCalledWith("reader");

    fireEvent.press(screen.getByRole("radio", { name: "Self-hosted server" }));
    expect(actions.selectBackendMode).not.toHaveBeenCalled();
    fireEvent.changeText(
      screen.getByLabelText("Server address"),
      "https://learn.example.com",
    );
    fireEvent.press(screen.getByRole("button", { name: "Save server" }));
    expect(actions.selectBackendMode).toHaveBeenCalledWith(true);
    expect(actions.changeBackendBaseUrl).toHaveBeenCalledWith(
      "https://learn.example.com",
    );

    fireEvent.press(screen.getByLabelText("Close sign-in options"));
    fireEvent.press(screen.getByTestId("advanced-sign-in-backdrop"));
    rendered.UNSAFE_getByType(Modal).props.onRequestClose();
    expect(actions.closeAdvanced).toHaveBeenCalledTimes(4);
  });

  it("centers the add-account form and keeps a dedicated back action", () => {
    const actions = createActions();

    const rendered = renderLoginSurface(
      <LoginSurface
        actions={actions}
        state={{ ...baseState, mode: "add-account" }}
        showCreateAccount
      />,
    );

    fireEvent.press(screen.getByLabelText("Back to account manager"));
    expect(actions.openAccountManager).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Back to account manager")).toBeNull();
    expect(screen.getByText("Need a new account?")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeVisible();
    expect(
      StyleSheet.flatten(
        rendered.UNSAFE_getByType(ScrollView).props.contentContainerStyle,
      ),
    ).toEqual(expect.objectContaining({ justifyContent: "center" }));
  });

  it("centers Welcome inside asymmetric safe areas", () => {
    const actions = createActions();

    const rendered = renderLoginSurface(
      <LoginSurface actions={actions} state={baseState} />,
    );

    const { contentInset, contentContainerStyle } =
      rendered.UNSAFE_getByType(ScrollView).props;
    expect(contentInset).toBeUndefined();
    expect(StyleSheet.flatten(contentContainerStyle)).toMatchObject({
      justifyContent: "center",
      paddingTop: 75,
      paddingBottom: 50,
    });
  });

  it("keeps the email form scrollable and returns to the method picker", () => {
    const actions = createActions();
    const rendered = renderLoginSurface(
      <LoginSurface actions={actions} state={baseState} />,
    );
    fireEvent.press(screen.getByTestId("login-email"));
    expect(rendered.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe(
      "padding",
    );
    const scroll = rendered.UNSAFE_getByType(ScrollView).props;
    expect(scroll.contentInsetAdjustmentBehavior).toBe("never");
    expect(scroll.keyboardShouldPersistTaps).toBe("handled");
    expect(
      StyleSheet.flatten(scroll.contentContainerStyle).justifyContent,
    ).toBe("center");
    fireEvent.press(
      screen.getByRole("button", { name: "All sign-in methods" }),
    );
    expect(actions.changePassword).toHaveBeenCalledWith("");
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.getByRole("header", { name: "Welcome" })).toBeVisible();
  });

  it("lets only the open sheet handle keyboard avoidance", () => {
    const rendered = renderLoginSurface(
      <LoginSurface
        actions={createActions()}
        state={{ ...baseState, advancedOpen: true }}
      />,
    );
    const [page, sheet] = rendered.UNSAFE_getAllByType(KeyboardAvoidingView);
    expect(page.props.enabled).toBe(false);
    expect(sheet.props.behavior).toBe("padding");
    const [pageScroll, sheetScroll] = rendered.UNSAFE_getAllByType(ScrollView);
    expect(
      StyleSheet.flatten(pageScroll.props.contentContainerStyle).justifyContent,
    ).toBe("center");
    expect(sheetScroll.props.keyboardShouldPersistTaps).toBe("handled");
    expect(sheetScroll.props.automaticallyAdjustKeyboardInsets).not.toBe(true);
    expect(screen.queryByText("Saved Accounts")).toBeNull();
    expect(screen.queryByText("Server")).toBeNull();
  });

  it("explains missing credentials when the user submits an empty form", () => {
    const actions = createActions();

    renderLoginSurface(
      <LoginSurface
        actions={actions}
        state={{ ...baseState, email: "", password: "" }}
      />,
    );

    fireEvent.press(screen.getByTestId("login-email"));
    const submitButton = screen.getByRole("button", { name: "Sign in" });
    expect(submitButton).not.toBeDisabled();
    fireEvent.press(submitButton);
    expect(actions.submit).not.toHaveBeenCalled();
    expect(screen.getByText("Enter your email.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
  });

  it("lets the user reveal and hide the password", () => {
    const actions = createActions();

    renderLoginSurface(<LoginSurface actions={actions} state={baseState} />);

    fireEvent.press(screen.getByTestId("login-email"));
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(true);
    fireEvent.press(screen.getByLabelText("Show password"));
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(false);
    fireEvent.press(screen.getByLabelText("Hide password"));
    expect(screen.getByLabelText("Password").props.secureTextEntry).toBe(true);
  });

  it("shows credential feedback and keeps one sign-in options entry", () => {
    const actions = createActions();

    renderLoginSurface(
      <LoginSurface
        actions={actions}
        state={{
          ...baseState,
          error: "Email or password is incorrect.",
        }}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Email or password is incorrect.",
    );
    fireEvent.press(screen.getByText("NoQuitLingo Cloud"));
    expect(actions.openAdvanced).toHaveBeenCalledTimes(1);
  });

  it("rejects a server path instead of silently stripping it", () => {
    const actions = createActions();

    renderLoginSurface(
      <LoginSurface
        actions={actions}
        state={{ ...baseState, advancedOpen: true }}
      />,
    );

    fireEvent.press(screen.getByRole("radio", { name: "Self-hosted server" }));
    const serverUrlInput = screen.getByLabelText("Server address");
    fireEvent(serverUrlInput, "focus");
    fireEvent(serverUrlInput, "blur");
    expect(
      screen.getByText("Enter the address for your self-hosted server."),
    ).toBeTruthy();

    fireEvent.changeText(serverUrlInput, "https://learn.example.com/api");
    expect(
      screen.queryByText(
        "Enter a server address such as https://learn.example.com, without /api.",
      ),
    ).toBeNull();
    fireEvent(serverUrlInput, "blur");
    expect(
      screen.getByText(
        "Enter a server address such as https://learn.example.com, without /api.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save server" })).toBeDisabled();
    expect(actions.selectBackendMode).not.toHaveBeenCalled();
    expect(actions.changeBackendBaseUrl).not.toHaveBeenCalled();
  });
});
