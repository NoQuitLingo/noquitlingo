import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, screen, waitFor } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import { LoginScreen } from "../../../app/auth/login";

const loginMocks = vi.hoisted(() => ({
  login: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  setBackendBaseUrl: vi.fn(),
  setBackendOverrideEnabled: vi.fn(),
  beginMobileLoginAccountAttempt: vi.fn(),
  initializeAuthRuntimeFromStorage: vi.fn(),
  rollbackMobileLoginAccountAttempt: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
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
  beginMobileLoginAccountAttempt: loginMocks.beginMobileLoginAccountAttempt,
  getApiBaseUrl: () => "http://127.0.0.1:8000",
  initializeAuthRuntimeFromStorage: loginMocks.initializeAuthRuntimeFromStorage,
  rollbackMobileLoginAccountAttempt: loginMocks.rollbackMobileLoginAccountAttempt,
}));

vi.mock("../../navigation/authGuard", () => ({
  getMobileLoginSuccessRedirect: () => "/nav",
}));

vi.mock("../../lib/sseAuthCache", () => ({
  invalidateAuthenticatedSseHeader: vi.fn(),
  warmAuthenticatedSseHeader: vi.fn(),
}));

describe("LoginScreen behavior", () => {
  beforeEach(() => {
    loginMocks.login.mockReset();
    loginMocks.push.mockReset();
    loginMocks.replace.mockReset();
    loginMocks.setBackendBaseUrl.mockReset();
    loginMocks.setBackendOverrideEnabled.mockReset();
    loginMocks.beginMobileLoginAccountAttempt.mockReset();
    loginMocks.initializeAuthRuntimeFromStorage.mockReset();
    loginMocks.rollbackMobileLoginAccountAttempt.mockReset();

    loginMocks.login.mockResolvedValue(undefined);
    loginMocks.beginMobileLoginAccountAttempt.mockResolvedValue({
      accountId: "account-1",
      email: "reader@test.com",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
  });

  it("submits visible credentials and follows the success redirect", async () => {
    renderWithProviders(<LoginScreen />);

    fireEvent.changeText(
      screen.getByPlaceholderText("user@example.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByPlaceholderText("••••••••"), "pw123456");
    fireEvent.press(screen.getByText("Sign In"));

    await waitFor(() => {
      expect(loginMocks.login).toHaveBeenCalledWith(
        "reader@test.com",
        "pw123456",
      );
    });
    expect(loginMocks.replace).toHaveBeenCalledWith("/nav");
  });
});
