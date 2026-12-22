import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ProtectedRoute from "./ProtectedRoute";
import { authService } from "@noquitlingo/api";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  setVerificationOnlyClientScope,
} from "@noquitlingo/shared/client-policy";
import { getWebClientCache } from "../lib/webClientCache";

vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@noquitlingo/shared/client-cache");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  return { getWebClientCache: () => cache };
});

const mocks = vi.hoisted(() => ({
  auth: {
    isAuthenticated: false,
    loading: false,
    user: null as {
      email: string;
      is_verified: boolean;
      email_verification_required: boolean;
    } | null,
    revalidateUserProfile: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
  },
  desktopRuntime: {
    isDesktop: true,
    loading: false,
    desktopRuntimeMode: "local-only" as const,
    localProfile: {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    },
    settings: {},
  },
}));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => mocks.auth,
}));

vi.mock("../context/DesktopRuntimeContext", () => ({
  useDesktopRuntime: () => mocks.desktopRuntime,
}));

describe("ProtectedRoute Local-Only behavior", () => {
  beforeEach(() => {
    mocks.auth.isAuthenticated = true;
    mocks.auth.loading = false;
    mocks.auth.user = null;
    mocks.desktopRuntime.isDesktop = true;
    mocks.desktopRuntime.loading = false;
    mocks.desktopRuntime.desktopRuntimeMode = "local-only";
    mocks.desktopRuntime.localProfile = {
      localProfileId: "local-profile-1",
      displayName: "Local Profile",
    };
    mocks.desktopRuntime.settings = {};
  });

  it("does not mount learning until the remote account is email-verified", async () => {
    mocks.desktopRuntime.isDesktop = false;
    mocks.auth.user = {
      email: "pending@example.com",
      is_verified: false,
      email_verification_required: true,
    };
    authService.setSessionScope("pending-account");
    const unbind = bindClientPolicyAdmission(getWebClientCache());
    setVerificationOnlyClientScope("pending-account");
    const discovery = vi.spyOn(authService, "authFetch").mockResolvedValueOnce(
      Response.json({
        schema_version: 1,
        backend_version: null,
        features: { feedback: { state: "available" } },
      }),
    );
    expect((await ensureClientCapabilities())?.features.feedback?.state).toBe(
      "available",
    );
    const status = vi
      .spyOn(authService, "getEmailVerificationStatus")
      .mockResolvedValue({
        available: true,
        is_verified: false,
        retry_after_seconds: 60,
        verification_retry_after_seconds: 0,
        code_active: true,
        attempts_remaining: 3,
        turnstile_required: false,
      });
    const view = render(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Learning content</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );
    expect(screen.queryByText("Learning content")).not.toBeInTheDocument();
    expect(await screen.findByText("Verify your email")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Send feedback" }),
    ).not.toBeInTheDocument();
    expect(getWebClientCache().getScope()).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Log out" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(mocks.auth.logout).toHaveBeenCalledTimes(1);
    mocks.auth.user.is_verified = true;
    view.rerender(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Learning content</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );
    expect(screen.getByText("Learning content")).toBeInTheDocument();
    status.mockRestore();
    discovery.mockRestore();
    unbind();
    authService.setSessionScope(null);
  });

  it("renders the unified nav route for a valid Local-Only profile", () => {
    render(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Unified Dashboard</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByText("Unified Dashboard")).toBeInTheDocument();
    expect(screen.queryByText("Local workspace")).not.toBeInTheDocument();
  });

  it("keeps withdrawn content hidden and preserves the browser's reauthentication destination", async () => {
    mocks.auth.isAuthenticated = false;
    const view = render(
      <MemoryRouter initialEntries={["/nav"]}>
        <ProtectedRoute>
          <main>Private local content</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );
    expect(screen.queryByText("Private local content")).not.toBeInTheDocument();
    expect(screen.getByRole("heading")).toBeInTheDocument();
    view.unmount();

    mocks.desktopRuntime.isDesktop = false;
    const episode = vi
      .spyOn(authService, "getReauthenticationEpisode")
      .mockReturnValue(1);
    function LoginLocation() {
      const location = useLocation();
      return (
        <output data-testid="login-location">
          {JSON.stringify(location.state)}
        </output>
      );
    }
    try {
      render(
        <MemoryRouter initialEntries={["/reading/book?chapter=2#sentence-3"]}>
          <Routes>
            <Route
              path="/reading/book"
              element={
                <ProtectedRoute>
                  <main>Private reading content</main>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<LoginLocation />} />
          </Routes>
        </MemoryRouter>,
      );
      expect(
        JSON.parse((await screen.findByTestId("login-location")).textContent!),
      ).toEqual({
        returnTo: "/reading/book?chapter=2#sentence-3",
        reauthenticate: true,
      });
      expect(
        screen.queryByText("Private reading content"),
      ).not.toBeInTheDocument();
    } finally {
      episode.mockRestore();
    }
  });

  it("does not mount the audiobook study route for a Local-Only profile", () => {
    render(
      <MemoryRouter
        initialEntries={["/player/audiobook/book?origin=local&track=1"]}
      >
        <ProtectedRoute>
          <main>Audiobook study session</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );
    expect(
      screen.queryByText("Audiobook study session"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /This content source isn\x27t available with device-only storage/,
      ),
    ).toBeVisible();
  });

  it("renders the Stats route for a valid Local-Only profile", () => {
    render(
      <MemoryRouter initialEntries={["/performance"]}>
        <ProtectedRoute>
          <main>Performance Dashboard</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByText("Performance Dashboard")).toBeInTheDocument();
  });

  it("renders network-backed podcast discovery for a valid Local-Only profile", () => {
    render(
      <MemoryRouter initialEntries={["/podcast/search"]}>
        <ProtectedRoute>
          <main>Podcast Search</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.getByText("Podcast Search")).toBeInTheDocument();
  });

  it("renders a capability state instead of cloud login for unsupported local routes", () => {
    render(
      <MemoryRouter initialEntries={["/debug/analytics-tracker"]}>
        <ProtectedRoute>
          <main>Analytics Debug</main>
        </ProtectedRoute>
      </MemoryRouter>,
    );

    expect(screen.queryByText("Analytics Debug")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: "Connect to a server to use this feature",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
      "href",
      "/nav",
    );
  });
});
