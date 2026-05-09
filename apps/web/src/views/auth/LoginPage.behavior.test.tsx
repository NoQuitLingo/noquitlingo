import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import LoginPage from "./LoginPage";

const authMocks = vi.hoisted(() => ({
  login: vi.fn(),
  navigate: vi.fn(),
  updateSetting: vi.fn(),
  beginLoginAccountAttempt: vi.fn(),
  rollbackLoginAccountAttempt: vi.fn(),
  activateAccountById: vi.fn(),
  checkRegistrationStatus: vi.fn(),
  initializeAuthBaseUrlFromSettings: vi.fn(),
  initializeAuthBaseUrlFromStorage: vi.fn(),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => authMocks.navigate,
  };
});

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    login: authMocks.login,
  }),
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    actions: {
      updateSetting: authMocks.updateSetting,
    },
  }),
}));

vi.mock("../../api/auth", () => ({
  activateAccountById: authMocks.activateAccountById,
  checkRegistrationStatus: authMocks.checkRegistrationStatus,
  initializeAuthBaseUrlFromSettings: authMocks.initializeAuthBaseUrlFromSettings,
  initializeAuthBaseUrlFromStorage: authMocks.initializeAuthBaseUrlFromStorage,
}));

vi.mock("../../utils/runtimeOrigin", () => ({
  getRuntimeOrigin: () => "http://127.0.0.1:8000",
}));

vi.mock("./loginAccountPersistence", () => ({
  beginLoginAccountAttempt: authMocks.beginLoginAccountAttempt,
  rollbackLoginAccountAttempt: authMocks.rollbackLoginAccountAttempt,
}));

describe("LoginPage behavior", () => {
  beforeEach(() => {
    localStorage.clear();
    authMocks.login.mockReset();
    authMocks.navigate.mockReset();
    authMocks.updateSetting.mockReset();
    authMocks.beginLoginAccountAttempt.mockReset();
    authMocks.rollbackLoginAccountAttempt.mockReset();
    authMocks.activateAccountById.mockReset();
    authMocks.checkRegistrationStatus.mockReset();
    authMocks.initializeAuthBaseUrlFromSettings.mockReset();
    authMocks.initializeAuthBaseUrlFromStorage.mockReset();

    authMocks.login.mockResolvedValue(undefined);
    authMocks.beginLoginAccountAttempt.mockReturnValue({ accountId: "account-1" });
    authMocks.checkRegistrationStatus.mockResolvedValue({
      registration_allowed: true,
    });
  });

  it("submits credentials through the public login form", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/email address/i), "admin@test.com");
    await user.type(screen.getByLabelText(/password/i), "secret-password");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(authMocks.login).toHaveBeenCalledWith(
        "admin@test.com",
        "secret-password",
      );
    });
    expect(authMocks.activateAccountById).toHaveBeenCalledWith("account-1");
    expect(authMocks.navigate).toHaveBeenCalledWith("/nav");
  });
});
