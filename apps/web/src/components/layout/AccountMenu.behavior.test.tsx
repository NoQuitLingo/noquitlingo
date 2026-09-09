import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@lumoralingo/i18n/react";
import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";

import { AccountMenu } from "./AccountMenu";

const {
  mockActivateAccountById,
  mockGetCurrentUser,
  mockLogout,
  mockRemoveAccountProfile,
} = vi.hoisted(() => ({
  mockActivateAccountById: vi.fn(),
  mockGetCurrentUser: vi.fn(),
  mockLogout: vi.fn().mockResolvedValue(undefined),
  mockRemoveAccountProfile: vi.fn(() => ({
    activeAccountId: null,
    accounts: [],
    tokensByAccountId: {},
  })),
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    user: { username: "Ada", email: "ada@example.com" },
    logout: mockLogout,
    setUser: vi.fn(),
  }),
}));

vi.mock("../../auth/accountProfiles", () => ({
  readAccountRegistry: () => ({
    activeAccountId: "active-account",
    accounts: [
      {
        id: "active-account",
        email: "ada@example.com",
        backendBaseUrl: "http://127.0.0.1:8000",
      },
      {
        id: "other-account",
        email: "other@example.com",
        backendBaseUrl: "https://api.example.com",
      },
    ],
    tokensByAccountId: {},
  }),
  removeAccountProfile: mockRemoveAccountProfile,
}));

vi.mock("../../api/auth", () => ({
  activateAccountById: mockActivateAccountById,
  changePassword: vi.fn(),
  getCurrentUser: mockGetCurrentUser,
  initializeAuthBaseUrlFromStorage: vi.fn(),
  removeAccountById: mockRemoveAccountProfile,
  uploadAvatar: vi.fn(),
}));

describe("AccountMenu settings mode", () => {
  beforeEach(() => {
    mockActivateAccountById.mockClear();
    mockGetCurrentUser.mockReset();
    mockGetCurrentUser.mockResolvedValue({
      username: "Other",
      email: "other@example.com",
    });
  });

  it("uses the native settings account layout", () => {
    render(
      <MemoryRouter>
        <AccountMenu mode="settings" />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("Account avatar")).toHaveTextContent("A");
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("127.0.0.1")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Account Actions" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Change Password" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add Account" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Saved Accounts" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Switch to other@example.com"),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Switch to ada@example.com"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Remove other@example.com from this device",
      }),
    ).toHaveTextContent("");
  });

  it("renders account actions in Simplified Chinese", async () => {
    const runtime = await createTestI18nRuntime("zh-CN");
    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter>
          <AccountMenu mode="settings" />
        </MemoryRouter>
      </I18nProvider>,
    );

    expect(
      screen.getByRole("heading", { name: "账号操作" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "修改密码" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("切换到 other@example.com"),
    ).toBeInTheDocument();
  });

  it("switches accounts by tapping a saved account row", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AccountMenu mode="settings" />
      </MemoryRouter>,
    );

    await user.click(screen.getByLabelText("Switch to other@example.com"));

    expect(mockActivateAccountById).toHaveBeenCalledWith("other-account");
  });
});

describe("AccountMenu menu mode", () => {
  it("confirms before signing out and removing the active account", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AccountMenu />
      </MemoryRouter>,
    );

    expect(screen.getAllByText("ada@example.com")).toHaveLength(1);
    expect(screen.getByText("Local - 127.0.0.1")).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", {
        name: "Remove active account from this device",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Switch Account")).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /^Log out$/ }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("menuitem", {
        name: "Remove active account from this device",
      }),
    );

    expect(
      screen.getByRole("dialog", {
        name: "Remove account from this device?",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Your LumoraLingo account and synced learning data/i),
    ).toBeInTheDocument();
    expect(mockLogout).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
      expect(mockRemoveAccountProfile).toHaveBeenCalledWith("active-account");
    });
  });
});
