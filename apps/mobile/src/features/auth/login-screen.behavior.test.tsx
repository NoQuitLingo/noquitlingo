import React from "react";
import { StyleSheet } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import { LoginScreen } from "../../../app/auth/login";

const loginMocks = vi.hoisted(() => ({
  login: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: {} as Record<string, string>,
  setBackendBaseUrl: vi.fn(),
  setBackendOverrideEnabled: vi.fn(),
  refreshUser: vi.fn(),
  activateMobileAccountById: vi.fn(),
  beginMobileLoginAccountAttempt: vi.fn(),
  initializeAuthRuntimeFromStorage: vi.fn(),
  readMobileAccountRegistry: vi.fn(),
  rollbackMobileLoginAccountAttempt: vi.fn(),
  syncMobilePreferencesOnce: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => loginMocks.searchParams,
  useRouter: () => ({
    canGoBack: () => false,
    push: loginMocks.push,
    replace: loginMocks.replace,
  }),
}));

vi.mock("@lumoralingo/shared", () => ({
  normalizeBackendOrigin: (value: string) => value.trim(),
}));

vi.mock("@lumoralingo/store", () => {
  const authState = {
    login: loginMocks.login,
    refreshUser: loginMocks.refreshUser,
  };
  const settingsState = {
    backendBaseUrl: "",
    backendOverrideEnabled: false,
    setBackendBaseUrl: loginMocks.setBackendBaseUrl,
    setBackendOverrideEnabled: loginMocks.setBackendOverrideEnabled,
  };

  return {
    useAuthStore: (selector: (state: typeof authState) => unknown) =>
      selector(authState),
    useSettingsStore: (selector: (state: typeof settingsState) => unknown) =>
      selector(settingsState),
  };
});

vi.mock("../../lib/platform-init", () => ({
  activateMobileAccountById: loginMocks.activateMobileAccountById,
  beginMobileLoginAccountAttempt: loginMocks.beginMobileLoginAccountAttempt,
  getApiBaseUrl: () => "http://127.0.0.1:8000",
  initializeAuthRuntimeFromStorage: loginMocks.initializeAuthRuntimeFromStorage,
  readMobileAccountRegistry: loginMocks.readMobileAccountRegistry,
  rollbackMobileLoginAccountAttempt:
    loginMocks.rollbackMobileLoginAccountAttempt,
  syncMobilePreferencesOnce: loginMocks.syncMobilePreferencesOnce,
}));

vi.mock("../../navigation/authGuard", () => ({
  getMobileLoginSuccessRedirect: () => "/nav",
}));

vi.mock("../../lib/sseAuthCache", () => ({
  invalidateAuthenticatedSseHeader: vi.fn(),
  warmAuthenticatedSseHeader: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function collectTextContent(node: unknown, output: string[] = []): string[] {
  if (!node || typeof node !== "object") {
    return output;
  }

  const treeNode = node as { type?: string; children?: unknown[] };
  if (treeNode.type === "Text") {
    const flatten = (value: unknown): string => {
      if (typeof value === "string" || typeof value === "number") {
        return String(value);
      }
      if (!value || typeof value !== "object") {
        return "";
      }
      const childNode = value as { children?: unknown[] };
      return childNode.children?.map(flatten).join("") ?? "";
    };
    output.push(treeNode.children?.map(flatten).join("") ?? "");
  }

  treeNode.children?.forEach((child) => collectTextContent(child, output));
  return output;
}

describe("LoginScreen behavior", () => {
  beforeEach(() => {
    loginMocks.login.mockReset();
    loginMocks.push.mockReset();
    loginMocks.replace.mockReset();
    loginMocks.setBackendBaseUrl.mockReset();
    loginMocks.setBackendOverrideEnabled.mockReset();
    loginMocks.refreshUser.mockReset();
    loginMocks.activateMobileAccountById.mockReset();
    loginMocks.beginMobileLoginAccountAttempt.mockReset();
    loginMocks.initializeAuthRuntimeFromStorage.mockReset();
    loginMocks.readMobileAccountRegistry.mockReset();
    loginMocks.rollbackMobileLoginAccountAttempt.mockReset();
    loginMocks.syncMobilePreferencesOnce.mockReset();
    loginMocks.searchParams = {};
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;

    loginMocks.login.mockResolvedValue(undefined);
    loginMocks.refreshUser.mockResolvedValue(undefined);
    loginMocks.syncMobilePreferencesOnce.mockResolvedValue(undefined);
    loginMocks.activateMobileAccountById.mockResolvedValue({
      activeAccountId: "acct-b",
    });
    loginMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
    loginMocks.beginMobileLoginAccountAttempt.mockResolvedValue({
      accountId: "account-1",
      email: "reader@test.com",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
  });

  it("renders the web-aligned login shell and copy", () => {
    renderWithProviders(<LoginScreen />);

    expect(screen.getByText("LumoraLingo")).toBeTruthy();
    expect(screen.getByText("Welcome Back")).toBeTruthy();
    expect(
      screen.getByText("Sign in to continue your linguistic journey."),
    ).toBeTruthy();
    expect(screen.getByText("Email Address")).toBeTruthy();
    expect(screen.getByPlaceholderText("your@email.com")).toBeTruthy();
    expect(screen.getByText("Connection Settings")).toBeTruthy();
    expect(screen.getByText("Default backend")).toBeTruthy();
    expect(screen.getByText("LumoraLingo English Platform")).toBeTruthy();
    expect(screen.getByText(/v2\.0\.0.*SYSTEM_READY/)).toBeTruthy();
  });

  it("submits visible credentials and follows the success redirect", async () => {
    renderWithProviders(<LoginScreen />);

    fireEvent.changeText(
      screen.getByPlaceholderText("your@email.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByLabelText("Password"), "pw123456");
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(loginMocks.login).toHaveBeenCalledWith(
        "reader@test.com",
        "pw123456",
      );
    });
    expect(loginMocks.replace).toHaveBeenCalledWith("/nav");
  });

  it("hydrates account preferences after first login before navigating", async () => {
    const preferencesSync = deferred<void>();
    loginMocks.syncMobilePreferencesOnce.mockReturnValueOnce(
      preferencesSync.promise,
    );

    renderWithProviders(<LoginScreen />);

    fireEvent.changeText(
      screen.getByPlaceholderText("your@email.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByLabelText("Password"), "pw123456");
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(loginMocks.syncMobilePreferencesOnce).toHaveBeenCalledTimes(1);
    });
    expect(loginMocks.replace).not.toHaveBeenCalled();

    preferencesSync.resolve();
    await waitFor(() => {
      expect(loginMocks.replace).toHaveBeenCalledWith("/nav");
    });
  });

  it("prefills the dev account for Maestro in dev runtime", async () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    loginMocks.searchParams = { maestroLogin: "dev-admin" };

    renderWithProviders(<LoginScreen forcedMode="add-account" />);

    await waitFor(() => {
      expect(screen.getByDisplayValue("admin@test.com")).toBeTruthy();
    });
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(loginMocks.login).toHaveBeenCalledWith(
        "admin@test.com",
        "111admin@test.com",
      );
    });
  });

  it("shows a failed-login message and rolls back the account attempt", async () => {
    loginMocks.login.mockRejectedValueOnce(new Error("Invalid credentials"));

    renderWithProviders(<LoginScreen />);

    fireEvent.changeText(
      screen.getByPlaceholderText("your@email.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByLabelText("Password"), "wrongpass");
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(screen.getByText("Invalid credentials")).toBeTruthy();
    });
    expect(loginMocks.rollbackMobileLoginAccountAttempt).toHaveBeenCalledWith({
      accountId: "account-1",
      email: "reader@test.com",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    expect(loginMocks.replace).not.toHaveBeenCalled();
  });

  it("shows a pending state while login is in progress", async () => {
    const loginRequest = deferred<void>();
    loginMocks.login.mockReturnValueOnce(loginRequest.promise);

    renderWithProviders(<LoginScreen />);

    fireEvent.changeText(
      screen.getByPlaceholderText("your@email.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByLabelText("Password"), "pw123456");
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(screen.queryByText("Sign In")).toBeNull();
    });
    expect(loginMocks.login).toHaveBeenCalledTimes(1);

    loginRequest.resolve();
    await waitFor(() => {
      expect(loginMocks.replace).toHaveBeenCalledWith("/nav");
    });
  });

  it("shows saved accounts on the login screen and switches to one", async () => {
    loginMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: "acct-a",
      migratedLegacy: true,
      accounts: [
        {
          id: "acct-a",
          email: "active@test.com",
          backendBaseUrl: "https://active.example.com",
          status: "active",
          createdAt: "2026-04-08T00:00:00.000Z",
          lastUsedAt: "2026-04-08T00:00:00.000Z",
        },
        {
          id: "acct-b",
          email: "reader@test.com",
          backendBaseUrl: "https://reader.example.com",
          status: "active",
          createdAt: "2026-04-08T00:00:00.000Z",
          lastUsedAt: "2026-04-08T00:00:00.000Z",
        },
      ],
      tokensByAccountId: {
        "acct-a": { accessToken: "token-a", tokenExpiry: 100 },
        "acct-b": { accessToken: "token-b", tokenExpiry: 100 },
      },
    });

    const rendered = renderWithProviders(<LoginScreen />);

    expect(await screen.findByText("Signed in on this device")).toBeTruthy();
    expect(screen.queryByText("active@test.com")).toBeNull();
    expect(screen.queryByText("reader@test.com")).toBeNull();

    const textOrder = collectTextContent(rendered.toJSON());
    const connectionIndex = textOrder.indexOf("Connection Settings");
    const savedAccountsIndex = textOrder.indexOf("Signed in on this device");
    const registerIndex = textOrder.findIndex((text) =>
      text.includes("Don't have an account?"),
    );
    expect(connectionIndex).toBeLessThan(savedAccountsIndex);
    expect(savedAccountsIndex).toBeLessThan(registerIndex);

    fireEvent.press(screen.getByLabelText("Show signed in accounts"));

    expect(await screen.findByText("active@test.com")).toBeTruthy();
    expect(screen.getByText("reader@test.com")).toBeTruthy();

    const activeAccountRow = screen.getByTestId(
      "login-saved-account-row-acct-a",
    );
    const activeAccountIdentity = screen.getByTestId(
      "login-saved-account-identity-acct-a",
    );
    const activeAccountActions = screen.getByTestId(
      "login-saved-account-actions-acct-a",
    );
    expect(StyleSheet.flatten(activeAccountRow.props.style)).toMatchObject({
      alignItems: "stretch",
    });
    expect(StyleSheet.flatten(activeAccountIdentity.props.style)).toMatchObject(
      {
        width: "100%",
      },
    );
    expect(StyleSheet.flatten(activeAccountActions.props.style)).toMatchObject({
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      marginTop: 10,
    });

    fireEvent.press(screen.getByLabelText("Use reader@test.com"));

    await waitFor(() => {
      expect(loginMocks.activateMobileAccountById).toHaveBeenCalledWith(
        "acct-b",
      );
    });
    expect(loginMocks.refreshUser).toHaveBeenCalled();
    expect(loginMocks.replace).toHaveBeenCalledWith("/(tabs)/nav");
  });
});
