// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { StrictMode, useEffect } from "react";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./AuthContext";
import { authService, CACHED_SESSION_LEASE_MS } from "@noquitlingo/api";
import { getWebClientCache } from "../lib/webClientCache";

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
    localProfileId: undefined as string | null | undefined,
    getCurrentUser: vi.fn(),
    getAccessToken: vi.fn(),
    getCachedCurrentUser: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    revokeDownloads: vi.fn(async () => {}),
  };
});

// Auth routing units do not mount the browser business-data composition.
vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@noquitlingo/shared/client-cache");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  return { getWebClientCache: () => cache };
});

vi.mock("../api/auth", () => ({
  getAuthBaseUrl: () => mocks.authBaseUrl,
  getCurrentUserWithAdmission: async () => {
    const isCurrent = authService.captureRuntimeGuard();
    return { user: await mocks.getCurrentUser(), isCurrent };
  },
  getCachedCurrentUser: mocks.getCachedCurrentUser,
  getAuthSessionScope: () =>
    mocks.localProfileId !== undefined
      ? mocks.localProfileId
        ? JSON.stringify([
            "http://desktop.local",
            `local:${mocks.localProfileId}`,
          ])
        : null
      : mocks.activeAccountId &&
        JSON.stringify([mocks.authBaseUrl, mocks.activeAccountId]),
  bindDesktopLocalAuthProfile: async (profileId: string | null | undefined) => {
    mocks.localProfileId = profileId;
    authService.setSessionScope(
      profileId
        ? JSON.stringify(["http://desktop.local", `local:${profileId}`])
        : null,
    );
  },
  subscribeAuthSessionScope: () => () => {},
  subscribeAccessToken: () => () => {},
  initializeAuthBaseUrlFromStorage: vi.fn(),
  getAccessToken: mocks.getAccessToken,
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

vi.mock("../utils/audiobookDownloads", () => ({
  restoreAudiobookDownloadOwnerAdmission: async () => false,
  revokeAudiobookDownloadOwnerAdmission: mocks.revokeDownloads,
}));

let lastRemoteAdmission: ReturnType<typeof useAuth>["remoteAdmission"];
function Probe() {
  const {
    loading,
    isAuthenticated,
    revalidateUserProfile,
    setUser,
    user,
    logout,
    remoteAdmission,
  } = useAuth();
  useEffect(() => {
    lastRemoteAdmission = remoteAdmission;
  }, [remoteAdmission]);
  return (
    <div>
      <div data-testid="loading">{String(loading)}</div>
      <div data-testid="authenticated">{String(isAuthenticated)}</div>
      <div data-testid="user-id">{String(user?.id || "")}</div>
      <div data-testid="avatar-url">{String(user?.avatar_url || "")}</div>
      <div data-testid="remote-admitted">
        {String(remoteAdmission?.isCurrent() ?? false)}
      </div>
      <button type="button" onClick={() => void logout()}>
        Sign out
      </button>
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
    vi.useRealTimers();
    getWebClientCache().setScope(null);
  });

  beforeEach(() => {
    mocks.getCurrentUser.mockReset();
    mocks.getAccessToken.mockReset().mockResolvedValue(null);
    mocks.getCachedCurrentUser.mockReset().mockResolvedValue(null);
    mocks.login.mockReset();
    mocks.logout.mockReset();
    mocks.revokeDownloads.mockReset().mockResolvedValue(undefined);
    mocks.runtimeState.isDesktop = true;
    mocks.runtimeState.loading = false;
    mocks.runtimeState.desktopRuntimeMode = "unset";
    mocks.runtimeState.localProfile = null;
    mocks.activeAccountId = "account-1";
    mocks.authBaseUrl = "https://api.example.com";
    mocks.localProfileId = undefined;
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
    expect(authService.getSessionScope()).toBe(
      JSON.stringify(["http://desktop.local", "local:local-profile-1"]),
    );
    expect(getWebClientCache().getScope()).toBe(authService.getSessionScope());
  });

  it("retires a local session on sign out without re-admitting it after scope notification", async () => {
    mocks.runtimeState.desktopRuntimeMode = "local-only";
    mocks.runtimeState.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local",
    };
    renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true"),
    );
    const current = authService.captureRuntimeGuard();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false"),
    );
    expect(authService.getSessionScope()).toBeNull();
    expect(current()).toBe(false);
    expect(mocks.logout).not.toHaveBeenCalled();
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
    expect(screen.getByTestId("remote-admitted")).toHaveTextContent("true");
  });

  it("retires verified remote authority before logout's first storage wait", async () => {
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser.mockResolvedValue({
      id: 7,
      email: "ada@example.test",
    });
    let finish!: () => void;
    mocks.revokeDownloads.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("remote-admitted")).toHaveTextContent("true"),
    );
    const proof = lastRemoteAdmission!;
    const retire = vi.fn();
    proof.subscribeRetirement(retire);
    let finishProfile!: (value: { id: number; email: string }) => void;
    mocks.getCurrentUser.mockReturnValueOnce(
      new Promise((resolve) => {
        finishProfile = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(proof.isCurrent()).toBe(false);
    expect(retire).toHaveBeenCalledTimes(1);
    await act(async () => finishProfile({ id: 7, email: "ada@example.test" }));
    expect(screen.getByTestId("remote-admitted")).toHaveTextContent("false");
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    const calls = mocks.getCurrentUser.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(calls);
    await act(async () => finish());
  });

  it("keeps remote authority retired while Desktop restores a retained identity", async () => {
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser.mockResolvedValue({
      id: 7,
      email: "ada@example.test",
    });
    let finish!: (value: null) => void;
    const retained = vi
      .spyOn(authService, "getRetainedCurrentUser")
      .mockResolvedValue(null);
    const reason = vi
      .spyOn(authService, "getTokenClearReason")
      .mockReturnValue("expired");
    try {
      renderAuthProvider();
      await waitFor(() =>
        expect(screen.getByTestId("remote-admitted")).toHaveTextContent("true"),
      );
      const proof = lastRemoteAdmission!;
      const retire = vi.fn();
      proof.subscribeRetirement(retire);
      retained.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      act(() => window.dispatchEvent(new Event("auth:session-expired")));
      expect(retained).toHaveBeenCalled();
      expect(screen.getByTestId("user-id")).toHaveTextContent("7");
      expect(proof.isCurrent()).toBe(false);
      expect(retire).toHaveBeenCalledTimes(1);
      await act(async () => finish(null));
    } finally {
      retained.mockRestore();
      reason.mockRestore();
    }
  });

  it("admits a cross-tab login when its tokens arrive after the scope changed", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.getCurrentUser.mockResolvedValue({ id: 7, email: "ada@example.com" });
    const view = renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent("7"),
    );

    // The account registry is written before async login installs its token.
    mocks.activeAccountId = "account-2";
    mocks.getCurrentUser.mockResolvedValue(null);
    view.rerender(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false"),
    );
    const callsBeforeToken = mocks.getCurrentUser.mock.calls.length;
    mocks.getAccessToken.mockResolvedValue("account-two-token");
    mocks.getCurrentUser.mockResolvedValue({
      id: 8,
      email: "grace@example.com",
    });
    act(() => {
      // Access token, expiry and refresh token update the same registry key.
      for (let index = 0; index < 3; index++)
        window.dispatchEvent(
          new StorageEvent("storage", { key: "auth_account_registry_v1" }),
        );
    });
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent("8"),
    );
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(callsBeforeToken + 1);
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    expect(getWebClientCache().getScope()).toBe(
      JSON.stringify([mocks.authBaseUrl, "account-2"]),
    );
  });

  it("ignores a delayed token removal read from a retired account", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.getCurrentUser.mockResolvedValue({ id: 7, email: "ada@example.com" });
    const view = renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent("7"),
    );
    let finishOldRead!: (token: string | null) => void;
    mocks.getAccessToken.mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          finishOldRead = resolve;
        }),
    );
    act(() =>
      window.dispatchEvent(
        new StorageEvent("storage", { key: "auth_account_registry_v1" }),
      ),
    );
    await waitFor(() => expect(mocks.getAccessToken).toHaveBeenCalledTimes(1));

    mocks.activeAccountId = "account-2";
    mocks.getCurrentUser.mockResolvedValue({
      id: 8,
      email: "grace@example.com",
    });
    view.rerender(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent("8"),
    );
    const verifiedCalls = mocks.getCurrentUser.mock.calls.length;
    mocks.getAccessToken.mockResolvedValue("account-two-token");
    act(() =>
      window.dispatchEvent(
        new StorageEvent("storage", { key: "auth_account_registry_v1" }),
      ),
    );
    await waitFor(() => expect(mocks.getAccessToken).toHaveBeenCalledTimes(2));
    await act(async () => {
      finishOldRead(null);
    });
    expect(screen.getByTestId("user-id")).toHaveTextContent("8");
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(verifiedCalls);
    expect(getWebClientCache().getScope()).toBe(
      JSON.stringify([mocks.authBaseUrl, "account-2"]),
    );
  });

  it("does not admit a remote token storage event over a Local-Only profile", async () => {
    mocks.runtimeState.desktopRuntimeMode = "local-only";
    mocks.runtimeState.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local",
    };
    renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent(
        "local:local-profile-1",
      ),
    );
    mocks.getAccessToken.mockResolvedValue("unrelated-remote-token");
    act(() =>
      window.dispatchEvent(
        new StorageEvent("storage", { key: "auth_account_registry_v1" }),
      ),
    );
    await waitFor(() => expect(mocks.getAccessToken).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("user-id")).toHaveTextContent(
      "local:local-profile-1",
    );
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it("rebinds Local-Only after a remote round trip without publishing the remote user into its cache", async () => {
    mocks.runtimeState.desktopRuntimeMode = "local-only";
    mocks.runtimeState.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local",
    };
    const view = render(
      <StrictMode>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </StrictMode>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent(
        "local:local-profile-1",
      ),
    );
    const firstScope = getWebClientCache().getScope();
    const current = authService.captureRuntimeGuard();
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.runtimeState.localProfile = null;
    mocks.getCurrentUser.mockResolvedValue({
      id: 7,
      email: "remote@example.test",
    });
    view.rerender(
      <StrictMode>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </StrictMode>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent("7"),
    );
    expect(getWebClientCache().getScope()).not.toBe(firstScope);
    expect(current()).toBe(false);
    mocks.runtimeState.desktopRuntimeMode = "local-only";
    mocks.runtimeState.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local",
    };
    view.rerender(
      <StrictMode>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </StrictMode>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent(
        "local:local-profile-1",
      ),
    );
    expect(getWebClientCache().getScope()).toBe(firstScope);
    expect(current()).toBe(false);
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
    const originalAdmission = lastRemoteAdmission;

    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));

    await waitFor(() =>
      expect(screen.getByTestId("avatar-url")).toHaveTextContent(
        "/api/auth/avatars/new-avatar",
      ),
    );
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(lastRemoteAdmission).toBe(originalAdmission);
  });

  it("admits learning data only after a verification-only session is verified", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    const profile = {
      id: 7,
      email: "reader@example.com",
      email_verification_required: true,
    };
    mocks.getCurrentUser
      .mockResolvedValueOnce({ ...profile, is_verified: false })
      .mockResolvedValueOnce({ ...profile, is_verified: true });

    renderAuthProvider();

    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true"),
    );
    expect(getWebClientCache().getScope()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));

    await waitFor(() =>
      expect(getWebClientCache().getScope()).toBe(
        JSON.stringify([mocks.authBaseUrl, mocks.activeAccountId]),
      ),
    );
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

  it("publishes a leased profile and enables its cache before remote verification finishes", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCachedCurrentUser.mockResolvedValue({
      verifiedAt: Date.now() - 60_000,
      user: { id: "cached-user", email: "cached@example.com" },
    });
    let finish!: (user: null) => void;
    mocks.getCurrentUser.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent("cached-user"),
    );
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    expect(screen.getByTestId("remote-admitted")).toHaveTextContent("false");
    expect(getWebClientCache().getScope()).toBe(
      JSON.stringify([mocks.authBaseUrl, mocks.activeAccountId]),
    );
    await act(async () => {
      finish(null);
    });
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(getWebClientCache().getScope()).toBeNull();
  });

  it("does not reopen the public-route bootstrap gate when a login attempt binds another account", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser.mockResolvedValue(null);
    const view = renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("loading")).toHaveTextContent("false"),
    );
    let finish!: (value: null) => void;
    mocks.getCachedCurrentUser.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    mocks.activeAccountId = "login-attempt-account";
    view.rerender(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(getWebClientCache().getScope()).toBeNull();
    await act(async () => finish(null));
  });

  it("does not renew the display lease when verification is unavailable", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCachedCurrentUser.mockResolvedValue({
      verifiedAt: Date.now() - CACHED_SESSION_LEASE_MS + 1000,
      user: { id: "cached-user", email: "cached@example.com" },
    });
    mocks.getCurrentUser.mockRejectedValue(
      new TypeError("network unavailable"),
    );
    await act(async () => {
      renderAuthProvider();
    });
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1001);
    });
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(getWebClientCache().getScope()).toBeNull();
    warn.mockRestore();
  });

  it("keeps bootstrap settled after cached admission while its remote verification is pending", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCachedCurrentUser.mockResolvedValueOnce({
      verifiedAt: Date.now(),
      user: { id: "cached-user", email: "cached@example.test" },
    });
    let finish!: (value: null) => void;
    mocks.getCurrentUser
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue(null);
    const view = renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("user-id")).toHaveTextContent("cached-user"),
    );
    mocks.activeAccountId = "login-attempt-account";
    view.rerender(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(getWebClientCache().getScope()).toBeNull();
    await act(async () => finish(null));
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
  });

  it("clears a displayed session when profile revalidation confirms expiry", async () => {
    mocks.runtimeState.isDesktop = false;
    mocks.runtimeState.desktopRuntimeMode = "cloud";
    mocks.getCurrentUser
      .mockResolvedValueOnce({ id: "online-user", email: "online@example.com" })
      .mockResolvedValueOnce(null);
    renderAuthProvider();
    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("true"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Revalidate profile" }));
    await waitFor(() =>
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false"),
    );
    expect(getWebClientCache().getScope()).toBeNull();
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
