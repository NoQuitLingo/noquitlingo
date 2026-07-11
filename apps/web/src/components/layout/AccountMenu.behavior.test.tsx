import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AccountMenu } from "./AccountMenu";

const { mockActivateAccountById, mockGetCurrentUser } = vi.hoisted(() => ({
  mockActivateAccountById: vi.fn(),
  mockGetCurrentUser: vi.fn(),
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    user: { username: "Ada", email: "ada@example.com" },
    logout: vi.fn(),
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
  removeAccountProfile: vi.fn(),
}));

vi.mock("../../api/auth", () => ({
  activateAccountById: mockActivateAccountById,
  changePassword: vi.fn(),
  getCurrentUser: mockGetCurrentUser,
  initializeAuthBaseUrlFromStorage: vi.fn(),
  uploadAvatar: vi.fn(),
}));

describe("AccountMenu settings mode", () => {
  beforeEach(() => {
    mockActivateAccountById.mockClear();
    mockGetCurrentUser.mockReset();
    mockGetCurrentUser.mockResolvedValue({ username: "Other", email: "other@example.com" });
  });

  it("uses the native settings account layout", () => {
    render(
      <MemoryRouter>
        <AccountMenu mode="settings" />
      </MemoryRouter>,
    );

    expect(screen.getByLabelText("Account avatar")).toHaveTextContent("A");
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("http://127.0.0.1:8000")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Account Actions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change Password" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Account" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log out" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Saved Accounts" })).toBeInTheDocument();
    expect(screen.getByLabelText("Switch to other@example.com")).toBeInTheDocument();
    expect(screen.queryByLabelText("Switch to ada@example.com")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete other@example.com" })).toHaveTextContent("");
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
