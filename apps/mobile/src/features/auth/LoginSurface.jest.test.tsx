import React from "react";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import {
  fireEvent,
  render,
  screen,
  userEvent,
} from "@testing-library/react-native";
import { Modal, ScrollView, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import {
  LoginSurface,
  type LoginSurfaceActions,
  type LoginSurfaceState,
} from "./LoginSurface";

jest.mock("lucide-react-native", () => ({
  ArrowRight: "ArrowRight",
  Check: "Check",
  ChevronLeft: "ChevronLeft",
  Eye: "Eye",
  EyeOff: "EyeOff",
  Settings2: "Settings2",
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
  it("renders a compact login shell without legacy branding or diagnostics", () => {
    const actions = createActions();

    renderLoginSurface(<LoginSurface actions={actions} state={baseState} />);

    expect(screen.queryByText("NoQuitLingo")).toBeNull();
    expect(screen.queryByText("NoQuitLingo English Platform")).toBeNull();
    expect(screen.queryByText(/SYSTEM_READY/)).toBeNull();
    expect(screen.getByText("Sign-in options")).toBeTruthy();
    expect(screen.queryByText("Server")).toBeNull();
    expect(screen.getByRole("header", { name: "Sign in" })).toBeVisible();
    expect(screen.queryByText("Continue where you left off.")).toBeNull();

    fireEvent.press(screen.getByLabelText(/Open sign-in options/));
    expect(actions.openAdvanced).toHaveBeenCalledTimes(1);
  });

  it("shows a neutral heading and standalone Create account action in Simplified Chinese", async () => {
    const actions = createActions();
    const runtime = await createI18nRuntime({ locale: "zh-CN" });

    renderLoginSurface(
      <I18nProvider runtime={runtime}>
        <LoginSurface actions={actions} state={baseState} />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("header", { name: "登录 NoQuitLingo" }),
    ).toBeVisible();
    await userEvent
      .setup()
      .press(screen.getByRole("button", { name: "创建账号" }));
    expect(actions.openRegistration).toHaveBeenCalledTimes(1);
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

    expect(screen.getAllByText("Sign-in options")).toHaveLength(2);
    expect(screen.getByText("Saved session expired.")).toBeTruthy();
    expect(screen.getByText("Server for email sign-in")).toBeTruthy();
    expect(
      screen.queryByText(
        "Choose where manual email sign-in sends your credentials.",
      ),
    ).toBeNull();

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
      />,
    );

    fireEvent.press(screen.getByLabelText("Back to account manager"));
    expect(actions.openAccountManager).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Back to account manager")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Need a new account? Create account",
      }),
    ).toBeVisible();
    expect(
      StyleSheet.flatten(
        rendered.UNSAFE_getByType(ScrollView).props.contentContainerStyle,
      ),
    ).toEqual(expect.objectContaining({ justifyContent: "center" }));
  });

  it("centers the ordinary sign-in form inside asymmetric safe areas", () => {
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

  it("explains missing credentials when the user submits an empty form", () => {
    const actions = createActions();

    renderLoginSurface(
      <LoginSurface
        actions={actions}
        state={{ ...baseState, email: "", password: "" }}
      />,
    );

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
    fireEvent.press(screen.getByText("Sign-in options"));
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
