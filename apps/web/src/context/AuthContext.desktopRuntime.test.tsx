// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./AuthContext";

const mocks = vi.hoisted(() => {
  const runtimeState = {
    isDesktop: true,
    loading: false,
    desktopRuntimeMode: "unset",
    localProfile: null as null | {
      localProfileId: string;
      displayName: string;
    },
  };

  return {
    runtimeState,
    activeAccountId: "account-1" as string | null,
    authBaseUrl: "https://api.example.com",
    getCurrentUser: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  };
});

vi.mock("../api/auth", () => ({
  getAuthBaseUrl: () => mocks.authBaseUrl,
  getCurrentUser: mocks.getCurrentUser,
  login: mocks.login,
  logout: mocks.logout,
}));

vi.mock("../auth/accountProfiles", () => ({
  readAccountRegistry: () => ({
    activeAccountId: mocks.activeAccountId,
    accounts: [],
    tokensByAccountId: {},
  }),
}));

vi.mock("./DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => mocks.runtimeState,
}));

function Probe() {
  const { loading, isAuthenticated, revalidateUserProfile, setUser, user } =
    useAuth();
  return (
    <div>
      <div data-testid="loading">{String(loading)}</div>
      <div data-testid="authenticated">{String(isAuthenticated)}</div>
      <div data-testid="user-id">{String(user?.id || "")}</div>
      <div data-testid="avatar-url">{String(user?.avatar_url || "")}</div>
      <button type="button" onClick={() => void revalidateUserProfile()}>
        Revalidate profile
      </button>
      <button
        type="button"
        onClick={() =>
          setUser({
            id: 8,
            email: "grace@example.com",
            avatar_url: "/api/auth/avatars/account-two-avatar",
          })
        }
      >
        Use switched account
      </button>
    </div>
  );
}

function renderAuthProvider() {
  return render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

describe("AuthProvider desktop runtime gate", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mocks.getCurrentUser.mockReset();
    mocks.login.mockReset();
    mocks.logout.mockReset();
    mocks.runtimeState.isDesktop = true;
    mocks.runtimeState.loading = false;
    mocks.runtimeState.desktopRuntimeMode = "unset";
    mocks.runtimeState.localProfile = null;
    mocks.activeAccountId = "account-1";
    mocks.authBaseUrl = "https://api.example.com";
  });

  it("does not call cloud auth before desktop runtime mode is selected", async () => {
    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it("uses the local profile as a local-only session without cloud auth", async () => {
    mocks.runtimeState.desktopRuntimeMode = "local-only";
    mocks.runtimeState.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    };

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    expect(screen.getByTestId("user-id")).toHaveTextContent(
      "local:local-profile-1",
    );
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it("calls cloud auth in cloud mode", async () => {
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser.mockResolvedValue({
      id: 7,
      email: "ada@example.com",
    });

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true"),
    );
    expect(screen.getByTestId("user-id")).toHaveTextContent("7");
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1);
  });

  it("revalidates the remote user profile without blanking the current user", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser
      .mockResolvedValueOnce({
        id: 7,
        email: "ada@example.com",
        avatar_url: "/api/auth/avatars/old-avatar",
      })
      .mockResolvedValueOnce({
        id: 7,
        email: "ada@example.com",
        avatar_url: "/api/auth/avatars/new-avatar",
      });

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("avatar-url")).toHaveTextContent(
        "/api/auth/avatars/old-avatar",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));

    await waitFor(() =>
      expect(screen.getByTestId("avatar-url")).toHaveTextContent(
        "/api/auth/avatars/new-avatar",
      ),
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2);
  });

  it("preserves the remote user when profile revalidation fails", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser
      .mockResolvedValueOnce({
        id: 7,
        email: "ada@example.com",
        avatar_url: "/api/auth/avatars/current-avatar",
      })
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("network unavailable"));

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("avatar-url")).toHaveTextContent(
        "/api/auth/avatars/current-avatar",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("avatar-url")).toHaveTextContent(
      "/api/auth/avatars/current-avatar",
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");

    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId("avatar-url")).toHaveTextContent(
      "/api/auth/avatars/current-avatar",
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    await waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        "[client.action_failure]",
        expect.objectContaining({
          event: "client.action_failure",
          operation: "auth.profile.revalidate",
          severity: "warning",
        }),
      ),
    );
    warnSpy.mockRestore();
  });

  it("skips profile revalidation for a Desktop local-only profile", async () => {
    mocks.runtimeState.desktopRuntimeMode = "local-only";
    mocks.runtimeState.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    };

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));

    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(screen.getByTestId("user-id")).toHaveTextContent(
      "local:local-profile-1",
    );
  });

  it("discards a profile response after the active account scope changes", async () => {
    let resolveStaleProfile!: (profile: {
      id: number;
      email: string;
      avatar_url: string;
    }) => void;
    const staleProfilePromise = new Promise<{
      id: number;
      email: string;
      avatar_url: string;
    }>((resolve) => {
      resolveStaleProfile = resolve;
    });
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser
      .mockResolvedValueOnce({
        id: 7,
        email: "ada@example.com",
        avatar_url: "/api/auth/avatars/account-one-avatar",
      })
      .mockReturnValueOnce(staleProfilePromise);

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("avatar-url")).toHaveTextContent(
        "/api/auth/avatars/account-one-avatar",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    mocks.activeAccountId = "account-2";
    mocks.authBaseUrl = "https://other-api.example.com";
    fireEvent.click(
      screen.getByRole("button", { name: "Use switched account" }),
    );
    resolveStaleProfile({
      id: 7,
      email: "ada@example.com",
      avatar_url: "/api/auth/avatars/stale-account-one-avatar",
    });

    await waitFor(() =>
      expect(screen.getByTestId("avatar-url")).toHaveTextContent(
        "/api/auth/avatars/account-two-avatar",
      ),
    );
    expect(screen.getByTestId("user-id")).toHaveTextContent("8");
  });
});
